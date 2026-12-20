package io.github.maplestoryidle.shapi;

import java.net.URI;
import java.util.Locale;

final class Hub {
    // Store the origin only. Never persist a login link, path, token or credentials.
    static String origin(String url, boolean setup) {
        if (url == null || url.length() > 16384) return null;
        try {
            URI uri = URI.create(url);
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null
                    || uri.getRawUserInfo() != null || uri.getRawAuthority().contains("%")
                    || uri.getRawAuthority().endsWith(":")) return null;
            if (setup && (uri.getRawQuery() != null || uri.getRawFragment() != null ||
                    !(uri.getRawPath().isEmpty() || "/".equals(uri.getRawPath())))) return null;
            int port = uri.getPort();
            if (port == 0 || port > 65535) return null;
            String host = uri.getHost().toLowerCase(Locale.ROOT);
            return "https://" + host + (port < 0 || port == 443 ? "" : ":" + port);
        } catch (IllegalArgumentException invalid) {
            return null;
        }
    }

    static String fileName(String raw) {
        String name = raw.replaceAll("[^\\p{L}\\p{N} ._()-]", "_").trim();
        if (name.isEmpty() || name.startsWith(".")) return "download";
        return name.substring(0, Math.min(name.length(), 100));
    }
}
