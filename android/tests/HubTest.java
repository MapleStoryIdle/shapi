package io.github.maplestoryidle.shapi;

public final class HubTest {
    public static void main(String[] args) {
        String origin = "https://example.org";
        assert origin.equals(Hub.origin("HTTPS://EXAMPLE.ORG:443/", true));
        assert origin.equals(Hub.origin(origin + "/sessions/1?test=true", false));
        assert !origin.equals(Hub.origin(origin + ".evil.test/", false));
        assert !origin.equals(Hub.origin(origin + ":8443/", false));
        assert "https://localhost:8443".equals(Hub.origin("https://localhost:8443/", true));
        for (String bad : new String[] { "file:///tmp", "data:text/plain,foo", "javascript:alert(0)",
                "https://user@example.org", "https://a.test\\@example.org", "https://example.org%2fevil.com",
                "http://example.org", "https://example.org:65536", "https://example.org:0", "https://",
                "https://example.org:", "//example.org", "https://example.org\n.evil" }) {
            assert Hub.origin(bad, false) == null : bad;
        }
        for (String suffix : new String[] { "?key=x", "#test", "/sessions/1" }) {
            assert Hub.origin(origin + suffix, true) == null;
        }
        assert Hub.fileName("../test.txt").equals("download");
        assert Hub.fileName("记录.csv").equals("记录.csv");
        assert !Hub.fileName("a/b").contains("/");
    }
}
