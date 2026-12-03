import com.android.tools.smali.baksmali.BaksmaliOptions;
import com.android.tools.smali.baksmali.Adaptors.ClassDefinition;
import com.android.tools.smali.baksmali.Adaptors.MethodDefinition;
import com.android.tools.smali.baksmali.formatter.BaksmaliWriter;
import com.android.tools.smali.dexlib2.dexbacked.DexBackedDexFile;
import com.android.tools.smali.dexlib2.formatter.DexFormatter;
import com.android.tools.smali.dexlib2.iface.Method;
import com.google.gson.Gson;
import jadx.api.JadxArgs;
import jadx.api.JadxDecompiler;
import jadx.api.args.UseSourceNameAsClassNameAlias;

import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.zip.ZipFile;

public final class ApkDiff {
    private static final Gson JSON = new Gson();
    private static final int MB = 1024 * 1024;
    private static final int EVIDENCE_LIMIT = 65_536;
    private static final long MAX_EXPANDED_SIZE = 2_048L * MB;
    private static final int MAX_DEX_BYTES = 384 * MB;
    private static final BaksmaliOptions SMALI = new BaksmaliOptions();
    static {
        SMALI.debugInfo = false;
        SMALI.sequentialLabels = true;
        SMALI.accessorComments = false;
    }

    record MethodEntry(String raw, String signature, String dex, ClassDefinition owner, Method method, String digest, boolean ambiguous) {}
    record FileEntry(long bytes, String digest) {}
    record Apk(Map<String, MethodEntry> methods, Map<String, FileEntry> files, int dexCount) {}
    record Side(String raw, String dex) {}
    record Evidence(String baseline, String target, boolean truncated) {}
    record Change(String signature, String kind, Side baseline, Side target, boolean uncertain, long offset, int length) {}
    record FileChange(String path, String kind, Long baselineBytes, Long targetBytes) {}
    record Report(int baselineMethods, int targetMethods, int baselineDex, int targetDex, int unchanged, boolean mapped,
                  List<Change> methods, List<FileChange> files) {}

    public static void main(String[] args) {
        try {
            if (args[0].equals("compare")) {
                compare(Path.of(args[1]), Path.of(args[2]), args[3], args[4], Path.of(args[5]));
            } else if (args[0].equals("source")) {
                String left = source(args[1], args[3]);
                String right = source(args[2], args[4]);
                writeJson(Path.of(args[5]), new Evidence(limit(left), limit(right), isLong(left) || isLong(right)));
            } else {
                throw new IllegalArgumentException("无法识别 APK 对比操作。");
            }
        } catch (Exception error) {
            System.err.println(error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage());
            System.exit(1);
        } catch (OutOfMemoryError error) {
            System.err.println("APK 分析超出可用内存。请对比体积较小的完整 APK。");
            System.exit(1);
        }
    }

    private static void compare(Path baseline, Path target, String baselineMap, String targetMap, Path output) throws Exception {
        Apk before = readApk(baseline, ProguardMapping.read(baselineMap), "基准 APK");
        Apk after = readApk(target, ProguardMapping.read(targetMap), "新版 APK");
        var changes = new ArrayList<Change>();
        int unchanged = 0;
        long offset = 0;
        try (var stream = new BufferedOutputStream(Files.newOutputStream(output.resolve("methods.bin")))) {
            for (String key : keys(before.methods(), after.methods())) {
                MethodEntry oldMethod = before.methods().get(key);
                MethodEntry newMethod = after.methods().get(key);
                if (oldMethod != null && newMethod != null && oldMethod.digest().equals(newMethod.digest())) {
                    unchanged++;
                    continue;
                }
                String left = oldMethod == null ? null : smali(oldMethod.owner(), oldMethod.method());
                String right = newMethod == null ? null : smali(newMethod.owner(), newMethod.method());
                var evidence = new Evidence(limit(left), limit(right), isLong(left) || isLong(right));
                byte[] data = JSON.toJson(evidence).getBytes(StandardCharsets.UTF_8);
                stream.write(data);
                MethodEntry representative = newMethod == null ? oldMethod : newMethod;
                changes.add(new Change(representative.signature(), kind(oldMethod, newMethod), side(oldMethod), side(newMethod),
                        representative.ambiguous(), offset, data.length));
                offset += data.length;
            }
        }
        var fileChanges = new ArrayList<FileChange>();
        for (String key : keys(before.files(), after.files())) {
            var left = before.files().get(key);
            var right = after.files().get(key);
            if (left == null || right == null || !left.digest().equals(right.digest())) {
                fileChanges.add(new FileChange(key, kind(left, right), left == null ? null : left.bytes(), right == null ? null : right.bytes()));
            }
        }
        writeJson(output.resolve("report.json"), new Report(before.methods().size(), after.methods().size(), before.dexCount(),
                after.dexCount(), unchanged, !baselineMap.isEmpty(), changes, fileChanges));
    }

    private static Apk readApk(Path file, ProguardMapping mapping, String label) throws Exception {
        var methods = new HashMap<String, MethodEntry>();
        var files = new HashMap<String, FileEntry>();
        Set<String> classes = new HashSet<>();
        long size = 0;
        int dexBytes = 0;
        int dexCount = 0;
        try (ZipFile zip = new ZipFile(file.toFile())) {
            if (zip.getEntry("AndroidManifest.xml") == null) throw new IOException("缺少 AndroidManifest.xml，请选择完整 APK。");
            Set<String> names = new HashSet<>();
            var entries = zip.entries();
            while (entries.hasMoreElements()) {
                var entry = entries.nextElement();
                if (entry.isDirectory()) continue;
                if (!names.add(entry.getName())) throw new IOException("APK 中存在重名条目。");
                long bytes = entry.getSize();
                if (bytes < 0 || bytes > MAX_EXPANDED_SIZE - size) throw new IOException("APK 解压后超过 2 GB。");
                size += bytes;
                try (var stream = zip.getInputStream(entry)) {
                    if (!entry.getName().matches("[^/]+\\.dex")) {
                        files.put(entry.getName(), new FileEntry(bytes, hash(stream, bytes)));
                        continue;
                    }
                    if (bytes > MAX_DEX_BYTES - dexBytes) throw new IOException("APK 的 DEX 总大小超过 384 MB。");
                    dexBytes += (int) bytes;
                    byte[] data = stream.readNBytes((int) bytes + 1);
                    if (data.length != bytes) throw new IOException("DEX 长度和 APK 文件目录不一致。");
                    int offset = 0;
                    while (true) {
                        var dex = new DexBackedDexFile(null, data, offset);
                        dexCount++;
                        for (var cls : dex.getClasses()) {
                            if (!classes.add(cls.getType())) throw new IOException("APK 中存在重复的 DEX 类：" + cls.getType());
                            var owner = new ClassDefinition(SMALI, cls);
                            for (Method method : cls.getMethods()) {
                                String raw = DexFormatter.INSTANCE.getMethodDescriptor(method);
                                String signature = mapping.signature(raw);
                                boolean ambiguous = mapping.ambiguous(raw);
                                String key = ambiguous ? label + "\t" + raw : signature;
                                String text = mapping.normalize(smali(owner, method), raw, signature);
                                var item = new MethodEntry(raw, signature, entry.getName(), owner, method, hash(text), ambiguous);
                                if (methods.putIfAbsent(key, item) != null) throw new IOException("多个 DEX 方法对应同一签名：" + signature + "。请核对 mapping.txt。");
                            }
                        }
                        if (dex.isDexContainerLastEntry()) break;
                        int length = dex.getFileSize();
                        if (length <= 0 || length >= data.length - offset) throw new IOException("DEX 容器的分段长度无效。");
                        offset += length;
                    }
                }
            }
        } catch (Exception error) {
            throw new IOException(label + "解析失败。" + (error.getMessage() == null ? "请检查 APK 是否损坏。" : error.getMessage()), error);
        }
        if (dexCount == 0) throw new IOException(label + "没有 DEX 文件，请选择包含应用代码的 APK。");
        return new Apk(methods, files, dexCount);
    }

    private static String smali(ClassDefinition owner, Method method) throws IOException {
        var buffer = new StringWriter();
        var writer = new BaksmaliWriter(buffer);
        var implementation = method.getImplementation();
        if (implementation == null) MethodDefinition.writeEmptyMethodTo(writer, method, owner);
        else new MethodDefinition(owner, method, implementation).writeTo(writer);
        writer.flush();
        return buffer.toString().replace("\r\n", "\n");
    }

    private static String source(String apk, String raw) throws Exception {
        if (raw.isEmpty()) return null;
        var args = new JadxArgs();
        args.setInputFile(Path.of(apk).toFile());
        args.setSkipResources(true);
        args.setThreadsCount(2);
        args.setRenameFlags(Collections.emptySet());
        args.setUseSourceNameAsClassNameAlias(UseSourceNameAsClassNameAlias.NEVER);
        try (var decompiler = new JadxDecompiler(args)) {
            decompiler.load();
            int split = raw.indexOf("->");
            String owner = raw.substring(1, split - 1).replace('/', '.');
            var cls = decompiler.searchJavaClassByOrigFullName(owner);
            if (cls == null) return null;
            cls.getCodeInfo();
            var method = cls.searchMethodByShortId(raw.substring(split + 2));
            return method == null ? null : method.getCodeStr();
        }
    }

    private static String hash(String text) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8)));
    }

    private static String hash(InputStream stream, long expected) throws Exception {
        var digest = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[64 * 1024];
        long size = 0;
        for (int count; (count = stream.read(buffer)) != -1;) {
            size += count;
            if (size > expected) throw new IOException("条目长度和 APK 文件目录不一致。");
            digest.update(buffer, 0, count);
        }
        if (size != expected) throw new IOException("条目长度和 APK 文件目录不一致。");
        return HexFormat.of().formatHex(digest.digest());
    }

    private static Set<String> keys(Map<String, ?> left, Map<String, ?> right) {
        var all = new TreeSet<>(left.keySet());
        all.addAll(right.keySet());
        return all;
    }

    private static void writeJson(Path file, Object value) throws IOException {
        try (var writer = Files.newBufferedWriter(file)) { JSON.toJson(value, writer); }
    }

    private static boolean isLong(String text) { return text != null && text.length() > EVIDENCE_LIMIT; }
    private static String limit(String text) { return isLong(text) ? text.substring(0, EVIDENCE_LIMIT) + "\n…" : text; }
    private static String kind(Object before, Object after) { return before == null ? "added" : after == null ? "removed" : "changed"; }
    private static Side side(MethodEntry method) { return method == null ? null : new Side(method.raw(), method.dex()); }
}
