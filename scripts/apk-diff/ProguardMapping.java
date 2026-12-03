import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class ProguardMapping {
    private static final Pattern CLASS = Pattern.compile("^(\\S+) -> (\\S+):$");
    private static final Pattern MEMBER = Pattern.compile("^(?:\\d+:\\d+:)?(\\S+) ([^ (]+)(?:\\(([^)]*)\\)(?::\\d+(?::\\d+)?)?)? -> (\\S+)$");
    // Quoted literals, including escaped characters, must survive symbol rewriting.
    private static final String OBJECT = "L[^;\\s]+;";
    private static final String DESCRIPTOR = "\\[*(?:[VZBCSIJFD]|" + OBJECT + ")";
    private static final Pattern TOKEN = Pattern.compile("\"(?:[^\"\\\\]|\\\\.)*\"|" + OBJECT
            + "(?:->[^\\s,(:]+(?:\\([^)]*\\)" + DESCRIPTOR + "|:" + DESCRIPTOR + "))?");
    private static final Pattern TYPE = Pattern.compile(OBJECT);
    private final Map<String, String> types = new HashMap<>();
    private final Map<String, String> reverseTypes = new HashMap<>();
    private final Map<String, String> members = new HashMap<>();
    private final Set<String> ambiguous = new HashSet<>();

    static ProguardMapping read(String file) throws IOException {
        var result = new ProguardMapping();
        if (file.isEmpty()) return result;
        var path = Path.of(file);
        if (Files.size(path) > 64L * 1024 * 1024) throw new IOException("mapping.txt 超过 64 MB。");
        try (var reader = Files.newBufferedReader(path)) {
            for (String line; (line = reader.readLine()) != null;) {
                var rule = CLASS.matcher(line.strip());
                if (!line.isEmpty() && !Character.isWhitespace(line.charAt(0)) && rule.matches()) {
                    String original = descriptor(rule.group(1));
                    String obfuscated = descriptor(rule.group(2));
                    if (result.types.putIfAbsent(obfuscated, original) != null || result.reverseTypes.putIfAbsent(original, obfuscated) != null) {
                        throw new IOException("mapping.txt 中存在重复的类映射。");
                    }
                }
            }
        }
        if (result.types.isEmpty()) throw new IOException("mapping.txt 中未找到有效的类映射。");
        try (var reader = Files.newBufferedReader(path)) {
            String owner = null;
            for (String line; (line = reader.readLine()) != null;) {
                var rule = CLASS.matcher(line);
                if (rule.matches()) {
                    owner = descriptor(rule.group(2));
                    continue;
                }
                var member = MEMBER.matcher(line.strip());
                if (owner == null || line.isEmpty() || !Character.isWhitespace(line.charAt(0)) || !member.matches()) continue;
                String name = member.group(2);
                String returnType = descriptor(member.group(1));
                String args = member.group(3);
                String suffix = ":" + returnType;
                if (args != null) {
                    var params = new StringBuilder();
                    if (!args.isEmpty()) for (String param : args.split(",")) params.append(descriptor(param.strip()));
                    suffix = "(" + params + ")" + returnType;
                }
                String raw = owner + "->" + member.group(4) + result.replaceTypes(suffix, result.reverseTypes);
                String original = result.types.get(owner) + "->" + name + suffix;
                if (name.contains(".")) {
                    result.ambiguous.add(raw);
                    continue;
                }
                String previous = result.members.putIfAbsent(raw, original);
                if (previous != null && !previous.equals(original)) result.ambiguous.add(raw);
            }
        }
        return result;
    }

    String signature(String original) {
        return ambiguous.contains(original) ? original : members.getOrDefault(original, replaceTypes(original, types));
    }

    String normalize(String smali, String raw, String signature) {
        if (types.isEmpty()) return smali;
        int start = smali.indexOf(raw.substring(raw.indexOf("->") + 2));
        int end = smali.indexOf('\n');
        String body = end < 0 ? "" : smali.substring(end);
        String header = start >= 0 && start < end ? smali.substring(0, start) : ".method ";
        return header + signature + TOKEN.matcher(body).replaceAll(match -> {
            String token = match.group();
            return Matcher.quoteReplacement(token.startsWith("\"") ? token : signature(token));
        });
    }

    boolean ambiguous(String raw) { return ambiguous.contains(raw); }

    private String replaceTypes(String text, Map<String, String> from) {
        return TYPE.matcher(text).replaceAll(match -> Matcher.quoteReplacement(from.getOrDefault(match.group(), match.group())));
    }

    private static String descriptor(String type) {
        int dimensions = 0;
        while (type.endsWith("[]")) {
            dimensions++;
            type = type.substring(0, type.length() - 2);
        }
        return "[".repeat(dimensions) + switch (type) {
            case "void" -> "V";
            case "boolean" -> "Z";
            case "byte" -> "B";
            case "char" -> "C";
            case "short" -> "S";
            case "int" -> "I";
            case "long" -> "J";
            case "float" -> "F";
            case "double" -> "D";
            default -> "L" + type.replace('.', '/') + ";";
        };
    }
}
