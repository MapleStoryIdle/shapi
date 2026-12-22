// User GUI session only. No HTTP, shell, caller-supplied code or ambient file paths.
#import <Cocoa/Cocoa.h>
#import <Security/Security.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CommonCrypto/CommonDigest.h>
#import <sys/socket.h>
#import <sys/un.h>
#import <sys/file.h>
#import <sys/stat.h>
#import <dirent.h>
#import <poll.h>
#import <unistd.h>

static const int maxBytes = 2 * 1024 * 1024;
static NSDictionary *failure(NSString *reason) { return @{@"error":reason}; }
static NSString *string(id value) { return [value isKindOfClass:NSString.class] ? value : nil; }

// Bind to the actual connecting process, not a PID or a name in its message.
// Re-read the installed executable's CDHash for each connection: an atomic
// Runner upgrade changes that hash but never edits this signed bundle.
static NSData *codeHash(SecStaticCodeRef code) {
    CFDictionaryRef info = NULL;
    if (SecCodeCopySigningInformation(code, kSecCSSigningInformation, &info)) return nil;
    NSDictionary *dict = CFBridgingRelease(info);
    return dict[(__bridge NSString *)kSecCodeInfoUnique];
}
static BOOL authorized(int fd) {
    uid_t uid; gid_t gid;
    audit_token_t token;
    socklen_t size = sizeof token;
    if (getpeereid(fd, &uid, &gid) || uid != getuid() ||
        getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) || size != sizeof token) return NO;
    NSDictionary *attrs = @{(__bridge NSString *)kSecGuestAttributeAudit:[NSData dataWithBytes:&token length:size]};
    SecCodeRef guest = NULL;
    if (SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attrs, 0, &guest)) return NO;
    NSString *runner = [NSBundle.mainBundle objectForInfoDictionaryKey:@"SHAPIRunner"];
    SecStaticCodeRef installed = NULL;
    CFURLRef path = NULL;
    BOOL ok = runner && !SecCodeCopyPath(guest, 0, &path) &&
        [[(__bridge NSURL *)path path] isEqualToString:runner] &&
        !SecStaticCodeCreateWithPath((__bridge CFURLRef)[NSURL fileURLWithPath:runner], 0, &installed) &&
        [codeHash(guest) isEqual:codeHash(installed)] &&
        !SecCodeCheckValidity(guest, kSecCSDefaultFlags, NULL);
    if (installed) CFRelease(installed);
    if (path) CFRelease(path);
    CFRelease(guest);
    return ok;
}

static NSString *digest(NSData *data) {
    unsigned char bytes[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, bytes);
    NSMutableString *hex = [NSMutableString string];
    for (int i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) [hex appendFormat:@"%02x", bytes[i]];
    return hex;
}
static BOOL transfer(int fd, void *buf, size_t length, BOOL send) {
    while (length) {
        ssize_t n = send ? write(fd, buf, length) : read(fd, buf, length);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return NO;
        buf = (char *)buf + n;
        length -= n;
    }
    return YES;
}
static NSDictionary *metadata(struct stat st) {
    return @{@"size":@(st.st_size), @"modified":@(st.st_mtimespec.tv_sec * 1000LL + st.st_mtimespec.tv_nsec / 1000000),
             @"type":S_ISDIR(st.st_mode) ? @"directory" : S_ISREG(st.st_mode) ? @"file" : @"other"};
}
static NSDictionary *listing(int fd, BOOL probe) {
    DIR *dir = fdopendir(dup(fd));
    if (!dir) return failure(@"Directory unavailable");
    NSMutableArray *rows = [NSMutableArray array];
    struct dirent *entry;
    for (;;) {
        errno = 0;
        entry = readdir(dir);
        if (!entry || probe) break;
        const char *name = entry->d_name;
        if (!strcmp(name, ".") || !strcmp(name, "..")) continue;
        if (rows.count == 2000) { closedir(dir); return failure(@"Too many directory entries"); }
        struct stat st;
        NSString *label = [NSString stringWithUTF8String:name];
        if (!label || fstatat(fd, name, &st, AT_SYMLINK_NOFOLLOW) || S_ISLNK(st.st_mode)) continue;
        NSMutableDictionary *row = [metadata(st) mutableCopy];
        row[@"name"] = label;
        if (S_ISDIR(st.st_mode)) {
            int child = openat(fd, name, O_DIRECTORY | O_NOFOLLOW | O_RDONLY | O_CLOEXEC);
            if (child >= 0) {
                struct stat git;
                row[@"isGitRepo"] = !fstatat(child, ".git", &git, AT_SYMLINK_NOFOLLOW) &&
                    (S_ISDIR(git.st_mode) || S_ISREG(git.st_mode)) ? @YES : @NO;
                close(child);
            }
        }
        [rows addObject:row];
    }
    int err = errno;
    closedir(dir);
    return err && !entry ? failure(@"Directory unavailable") : @{@"entries":rows};
}
static NSDictionary *fileOp(int parent, const char *leaf, NSDictionary *q) {
    NSString *op = q[@"op"];
    if ([op isEqual:@"mkdir"]) {
        if (mkdirat(parent, leaf, 0700)) return failure(errno == EEXIST ? @"exists" : @"denied");
        return @{};
    }
    BOOL writing = [op isEqual:@"write"];
    NSString *expected = string(q[@"expectedHash"]);
    NSData *content = nil;
    if (writing) {
        if (!string(q[@"content"]) || (q[@"expectedHash"] && !expected)) return failure(@"Invalid write");
        content = [[NSData alloc] initWithBase64EncodedString:q[@"content"] options:0];
        if (!content || content.length > maxBytes) return failure(@"Invalid size");
    }
    // Each component is opened relative to a pinned directory descriptor.
    // Reject symlinks, devices and hard links; never truncate before checking.
    int flags = O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK;
    if (writing && !expected) flags |= O_RDWR | O_CREAT | O_EXCL;
    else flags |= writing ? O_RDWR : O_RDONLY;
    struct stat st;
    if ((!writing || expected) && (fstatat(parent, leaf, &st, AT_SYMLINK_NOFOLLOW) || !S_ISREG(st.st_mode)))
        return failure(@"Not a regular file");
    int fd = openat(parent, leaf, flags, 0600);
    if (fd < 0) return failure(errno == EEXIST ? @"exists" : @"File unavailable");
    @try {
        if (fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_nlink != 1 || st.st_size > maxBytes)
            return failure(@"Unsupported file or exceeds 2 MiB");
        NSMutableData *old = [NSMutableData dataWithLength:st.st_size];
        if (!transfer(fd, old.mutableBytes, old.length, NO)) return failure(@"Read failed");
        if (!writing) return @{@"content":[old base64EncodedStringWithOptions:0], @"info":metadata(st)};
        if (expected && ![digest(old) isEqual:expected]) return failure(@"File hash mismatch");
        if (lseek(fd, 0, SEEK_SET) < 0 || !transfer(fd, (void *)content.bytes, content.length, YES) ||
            ftruncate(fd, content.length)) return failure(@"Write failed");
        return @{@"hash":digest(content)};
    } @finally { close(fd); }
}
// Never run an external search tool with the Helper's file privileges.
typedef struct { int left, bytes; double until; BOOL truncated; } Budget;
static void searchDirectory(int fd, NSString *prefix, NSRegularExpression *needle, BOOL names,
                            NSMutableArray *hits, Budget *budget, int depth) {
    if (depth > 16) { budget->truncated = YES; return; }
    DIR *dir = fdopendir(dup(fd));
    if (!dir) { budget->truncated = YES; return; }
    struct dirent *entry;
    while ((entry = readdir(dir))) {
        @autoreleasepool {
            if (--budget->left <= 0 || hits.count >= 100 || NSProcessInfo.processInfo.systemUptime > budget->until) {
                budget->truncated = YES;
                break;
            }
            if (entry->d_name[0] == '.') continue;
            NSString *name = [NSString stringWithUTF8String:entry->d_name];
            if (!name || [@[@"node_modules", @"build", @"dist", @"target"] containsObject:name]) continue;
            struct stat st;
            if (fstatat(fd, entry->d_name, &st, AT_SYMLINK_NOFOLLOW)) continue;
            NSString *path = [prefix stringByAppendingPathComponent:name];
            int flags = O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC;
            if (S_ISDIR(st.st_mode)) {
                int child = openat(fd, entry->d_name, flags | O_DIRECTORY);
                if (child < 0) { budget->truncated = YES; continue; }
                searchDirectory(child, path, needle, names, hits, budget, depth+1);
                close(child);
            } else if (S_ISREG(st.st_mode) && st.st_nlink == 1) {
                if (names) {
                    if ([needle firstMatchInString:path options:0 range:NSMakeRange(0,path.length)])
                        [hits addObject:@{@"path":path}];
                    continue;
                }
                if (st.st_size > maxBytes) continue;
                if (st.st_size > budget->bytes) { budget->truncated = YES; break; }
                int file = openat(fd, entry->d_name, flags);
                if (file < 0) continue;
                if (fstat(file, &st) || !S_ISREG(st.st_mode) || st.st_nlink != 1 ||
                    st.st_size > maxBytes || st.st_size > budget->bytes) { close(file); continue; }
                budget->bytes -= (int)st.st_size;
                NSMutableData *data = [NSMutableData dataWithLength:st.st_size];
                BOOL ok = transfer(file, data.mutableBytes, data.length, NO);
                close(file);
                if (!ok || memchr(data.bytes, 0, data.length)) continue;
                NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
                __block int line = 0;
                [text enumerateLinesUsingBlock:^(NSString *s, BOOL *stop) {
                    line++;
                    if (s.length <= 500 && [needle firstMatchInString:s options:0 range:NSMakeRange(0,s.length)])
                        [hits addObject:@{@"path":path, @"line":@(line), @"text":s}];
                    if (hits.count >= 100 || (!(line % 1024) && NSProcessInfo.processInfo.systemUptime > budget->until)) {
                        *stop = YES;
                        budget->truncated = YES;
                    }
                }];
            }
        }
    }
    closedir(dir);
}
static NSDictionary *files(NSDictionary *q) {
    NSString *op = q[@"op"], *folder = string(q[@"folder"]), *path = string(q[@"path"]);
    if (![@[@"Desktop", @"Documents", @"Downloads"] containsObject:folder] || !path ||
        path.length > 4096 || [path rangeOfString:@"\0"].location != NSNotFound) return failure(@"Invalid path");
    NSArray<NSString *> *parts = path.length ? [path componentsSeparatedByString:@"/"] : @[];
    for (NSString *part in parts)
        if (!part.length || [part isEqual:@"."] || [part isEqual:@".."]) return failure(@"Invalid component");
    BOOL directory = [op isEqual:@"list"] || [op isEqual:@"probe"] || [op isEqual:@"stat"] || [op isEqual:@"search"];
    if (!directory && (!parts.count || ![@[@"mkdir", @"read", @"write"] containsObject:op])) return failure(@"Invalid action");
    int flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC;
    int fd = open([NSHomeDirectory() stringByAppendingPathComponent:folder].fileSystemRepresentation, flags);
    if (fd < 0) return failure(@"Protected folder denied or unavailable");
    @try {
        for (NSUInteger i = 0; i < parts.count - (directory ? 0 : 1); i++) {
            int child = openat(fd, parts[i].fileSystemRepresentation, flags);
            if (child < 0) return failure(@"Invalid directory");
            close(fd);
            fd = child;
        }
        if ([op isEqual:@"search"]) {
            NSString *query = string(q[@"query"]);
            if (!query.length || query.length > 160) return failure(@"Invalid query");
            NSString *pattern = [NSRegularExpression escapedPatternForString:query];
            BOOL names = [q[@"mode"] isEqual:@"file"];
            if (!names && [q[@"word"] isEqual:@YES]) pattern = [NSString stringWithFormat:@"(?<!\\w)%@(?!\\w)", pattern];
            NSRegularExpression *needle = [NSRegularExpression regularExpressionWithPattern:pattern
                options:[q[@"matchCase"] isEqual:@YES] ? 0 : NSRegularExpressionCaseInsensitive error:nil];
            if (!needle) return failure(@"Invalid query");
            Budget budget = { 3000, 16*1024*1024, NSProcessInfo.processInfo.systemUptime+3, NO };
            NSMutableArray *hits = [NSMutableArray array];
            searchDirectory(fd, @"", needle, names, hits, &budget, 0);
            return @{@"hits":hits, @"truncated":budget.truncated ? @YES : @NO};
        }
        if ([op isEqual:@"stat"]) {
            struct stat st;
            return fstat(fd, &st) ? failure(@"Stat failed") : @{@"info":metadata(st)};
        }
        return directory ? listing(fd, [op isEqual:@"probe"]) : fileOp(fd, parts.lastObject.fileSystemRepresentation, q);
    } @finally { close(fd); }
}

// The AppleScript is sealed inside the app. Only an exact non-settings VPN
// title from the current menu can be pressed. No arbitrary AppleScript RPC.
static NSDictionary *vpn(NSString *title) {
    if (!title || title.length > 256 || [title rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound ||
        [title.lowercaseString containsString:@"tailscale"]) return failure(@"Invalid title");
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:@"/usr/bin/osascript"];
    task.arguments = @[[NSBundle.mainBundle pathForResource:@"vpn" ofType:@"applescript"], title];
    task.environment = @{@"PATH":@"/usr/bin:/bin"};
    NSPipe *out = NSPipe.pipe;
    task.standardOutput = out;
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    if (![task launchAndReturnError:nil]) return failure(@"Automation unavailable");
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC), dispatch_get_global_queue(0, 0), ^{
        if (task.running) [task terminate];
    });
    NSData *data = [out.fileHandleForReading readDataToEndOfFile];
    [task waitUntilExit];
    if (task.terminationStatus || data.length > 65536) return failure(@"Check VPN menu, Automation and Accessibility permissions");
    NSString *menu = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    return menu ? @{@"menu":menu} : failure(@"Invalid menu");
}
static BOOL serve(int fd) {
    struct timeval timeout = { 5, 0 };
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof timeout);
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof timeout);
    uint32_t size;
    if (!authorized(fd) || !transfer(fd, &size, sizeof size, NO) || ntohl(size) > 3 * 1024 * 1024) return NO;
    NSMutableData *input = [NSMutableData dataWithLength:ntohl(size)];
    if (!transfer(fd, input.mutableBytes, input.length, NO)) return NO;
    id q = [NSJSONSerialization JSONObjectWithData:input options:0 error:nil];
    if (![q isKindOfClass:NSDictionary.class] || !string(q[@"op"])) return NO;
    NSString *op = q[@"op"];
    BOOL stop = [op isEqual:@"stop"];
    NSDictionary *reply;
    if ([op isEqual:@"status"] || stop)
        reply = @{@"protocol":@1, @"pid":@(getpid()), @"accessibility":AXIsProcessTrusted() ? @YES : @NO};
    else if ([op isEqual:@"vpn"]) reply = vpn(string(q[@"title"]));
    else reply = files(q);
    NSData *output = [NSJSONSerialization dataWithJSONObject:reply options:0 error:nil];
    size = htonl((uint32_t)output.length);
    if (transfer(fd, &size, sizeof size, YES)) transfer(fd, (void *)output.bytes, output.length, YES);
    return stop;
}
static void listenForRunner(void) {
    signal(SIGPIPE, SIG_IGN);
    umask(0077);
    NSString *root = NSBundle.mainBundle.bundlePath.stringByDeletingLastPathComponent;
    int lock = open([root stringByAppendingPathComponent:@"lock"].fileSystemRepresentation,
                    O_CREAT | O_NOFOLLOW | O_RDWR | O_CLOEXEC, 0600);
    if (lock < 0 || flock(lock, LOCK_EX | LOCK_NB)) exit(1);
    int sock = socket(AF_UNIX, SOCK_STREAM, 0);
    fcntl(sock, F_SETFD, FD_CLOEXEC);
    struct sockaddr_un address = { .sun_len=sizeof address, .sun_family=AF_UNIX };
    NSString *path = [root stringByAppendingPathComponent:@"ipc"];
    if (strlcpy(address.sun_path, path.fileSystemRepresentation, sizeof address.sun_path) >= sizeof address.sun_path) exit(1);
    unlink(address.sun_path);
    if (bind(sock, (struct sockaddr *)&address, sizeof address) || listen(sock, 8)) exit(1);
    struct pollfd item = { .fd=sock, .events=POLLIN };
    while (poll(&item, 1, 60000) > 0) {
        @autoreleasepool {
            int fd = accept(sock, NULL, NULL);
            if (fd < 0) break;
            fcntl(fd, F_SETFD, FD_CLOEXEC);
            BOOL stop = serve(fd);
            close(fd);
            if (stop) break;
        }
    }
    unlink(address.sun_path);
    close(sock);
    exit(0);
}
int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ @autoreleasepool { listenForRunner(); } });
        [NSApp run];
    }
    return 0;
}
