import type { CommandWatchKind } from '@hapi/protocol/schemas';

const ORDER: CommandWatchKind[] = ['read', 'command', 'typecheck', 'test', 'build'];
type Classification = { kind: CommandWatchKind; autoEligible: boolean };

function shellParts(command: string): { segments: string[][]; background: boolean } {
    const segments: string[][] = [];
    let words: string[] = [];
    let word = '';
    let quote = '';
    let background = false;
    const pushWord = () => {
        if (word) words.push(word);
        word = '';
    };
    const pushSegment = () => {
        pushWord();
        if (words.length) segments.push(words);
        words = [];
    };
    for (let i = 0; i < command.length; i += 1) {
        const char = command[i];
        if (char === '\\' && quote !== "'" && i + 1 < command.length) {
            word += command[++i];
        } else if (quote) {
            if (char === quote) quote = '';
            else word += char;
        } else if (char === '"' || char === "'") {
            quote = char;
        } else if (char === '&' && command[i + 1] === '&') {
            pushSegment();
            i += 1;
        } else if (char === '&' && command[i - 1] !== '>' && command[i - 1] !== '<' && command[i + 1] !== '>') {
            background = true;
            pushSegment();
        } else if (char === ';' || char === '|' || char === '\n') {
            pushSegment();
        } else if (/\s/.test(char)) {
            pushWord();
        } else {
            word += char;
        }
    }
    pushSegment();
    return { segments, background };
}

function classifySegment(words: string[], depth: number): Classification | null {
    const known = (kind: CommandWatchKind): Classification => ({ kind, autoEligible: true });
    let index = 0;
    while (index < words.length) {
        const token = words[index];
        if (/^[A-Za-z_][\w]*=/.test(token) || ['time', 'command', 'exec'].includes(token)) {
            index += 1;
        } else if (token === 'env') {
            index += 1;
            while (words[index]?.startsWith('-')) {
                const option = words[index++];
                if (option === '-u' || option === '--unset' || option === '-C' || option === '--chdir') index += 1;
                if (option === '--') break;
            }
        } else break;
    }
    const tool = (words[index] ?? '').split('/').at(-1) ?? '';
    const args = words.slice(index + 1);
    const runner = /^(?:npm|pnpm|yarn|bun|npx|bunx|uv)$/.test(tool);
    const actionArgs = runner ? args.filter((arg, i) =>
        !/^(?:--cwd|--prefix|-C|--dir|--filter)(?:=.*)?$/.test(arg)
        && !/^(?:--cwd|--prefix|-C|--dir|--filter)$/.test(args[i - 1] ?? '')
    ) : args;
    const firstIndex = actionArgs.findIndex(arg => !arg.startsWith('-'));
    const first = actionArgs[firstIndex] ?? '';
    const [script, ...scriptArgs] = (['run', 'run-script', 'exec', 'dlx'].includes(first)
        ? actionArgs.slice(firstIndex + 1).filter(arg => !arg.startsWith('-'))
        : actionArgs.slice(Math.max(0, firstIndex)));
    if (/^(?:bash|zsh|sh|dash|fish)$/.test(tool) && depth < 3) {
        const commandIndex = args.findIndex(arg => /^-[a-z]*c[a-z]*$/i.test(arg));
        if (commandIndex !== -1 && args[commandIndex + 1]) return classifyCommandTimeout(args[commandIndex + 1], depth + 1);
    }

    const action = runner ? script ?? '' : first;
    const command = runner ? script ?? '' : tool;
    const nestedArgs = runner ? scriptArgs : args;
    const knownTaskRunner = runner || /^(?:cargo|go|dotnet|swift|bazel|zig|make|mvnw?|gradlew?)$/.test(tool);
    const knownBuilder = knownTaskRunner || /^(?:docker|vite|next|nuxt|astro|webpack|rollup|tsup|esbuild)$/.test(tool);
    const watcher = /^(?:vite|jest|vitest|tsc|webpack|rollup|tsup|esbuild|cargo|watchexec|nodemon|turbo|nx)$/.test(command);
    if (args.some(arg => /^--watch(?:$|=true$|-all$|All$)/.test(arg))
        || (watcher && args.includes('-w'))
        || /^(?:watch|watchexec|nodemon|nohup|disown|setsid|air|forever)$/.test(command)
        || (runner && /^(?:[^:]+:)*(?:dev|watch|serve|start)(?::|$)/.test(action))
        || (command === 'vite' && (!nestedArgs.length || nestedArgs[0] !== 'build'))
        || (command === 'vitest' && !nestedArgs.includes('run') && !args.includes('--run'))
        || (/^(?:next|nuxt|astro|svelte-kit|webpack|cargo|air|go|dotnet)$/.test(command) && /^(?:dev|watch|serve|start)$/.test(nestedArgs[0] ?? action))
        || (tool === 'docker' && args.some(arg => arg === '-d' || arg === '--detach'))
        || (tool === 'pm2' && first === 'start')
        || (tool === 'tail' && args.some(arg => /^-[a-z]*[fF][a-z]*$|^--follow(?:$|=)/.test(arg)))
        || (/^(?:python[\d.]*|py)$/.test(tool) && args.includes('http.server'))) return null;

    if ((knownTaskRunner && /^(?:[^:]+:)*test(?::|$)/.test(action))
        || /^(?:jest|vitest|pytest|playwright|mocha|ava|tap|ctest)$/.test(command)) return known('test');
    if ((knownBuilder && /^(?:[^:]+:)*build(?::|$)/.test(action))
        || /^(?:make|cmake|ninja|xcodebuild)$/.test(command)
        || (command === 'tsc' && args.some(arg => arg === '-b' || arg === '--build'))) return known('build');
    if ((runner && /^(?:[^:]+:)*(?:typecheck|type-check|check-types)(?::|$)/.test(action))
        || /^(?:tsc|mypy|pyright)$/.test(command)) return known('typecheck');

    if (!words.some(word => /^(?:[<>]|\d+>)/.test(word))
        && !args.some(arg => /^(?:--output(?:$|=)|-i[\w.]*)/.test(arg))
        && (/^(?:cd|pwd|ls|stat|cat|head|tail|wc|file|which|whereis|realpath|readlink|du|df|rg|grep|diff|git|find|sed|echo|printf|true)$/.test(tool))
        && (tool !== 'git' || /^(?:status|show|log|diff|rev-parse|ls-files|ls-tree|describe)$/.test(first))
        && (tool !== 'find' || !args.some(arg => /^(?:-exec(?:dir)?|-ok(?:dir)?|-delete|-fprint.*)$/.test(arg)))
        && (tool !== 'rg' || !args.some(arg => /^--pre(?:$|=)/.test(arg)))
        && (tool !== 'sed' || !args[0]?.includes('w'))) return known('read');
    return { kind: 'command', autoEligible: tool === 'sleep' };
}

export function classifyCommandTimeout(command: string, depth = 0): Classification | null {
    const { segments, background } = shellParts(command);
    if (background) return null;
    let kind: CommandWatchKind = segments.length ? 'read' : 'command';
    let autoEligible = segments.length > 0 && !/[\x60]|\$\(|[(){}]/.test(command);
    for (const segment of segments) {
        const next = classifySegment(segment, depth);
        if (!next) return null;
        if (ORDER.indexOf(next.kind) > ORDER.indexOf(kind)) kind = next.kind;
        autoEligible &&= next.autoEligible;
    }
    return { kind, autoEligible };
}
