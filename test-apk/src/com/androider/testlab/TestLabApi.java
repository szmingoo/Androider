package com.androider.testlab;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

final class TestLabApi {
    static final String DEFAULT_SERVER = "http://127.0.0.1:8765";
    private final String server, token;

    static final class Failure extends Exception {
        final int status;
        Failure(int status, String message) { super(message); this.status = status; }
    }

    static final class Session {
        final String username, token;
        Session(JSONObject item) throws JSONException {
            username = item.getString("username"); token = item.getString("token");
            if (username.isEmpty() || !token.matches("[A-Za-z0-9_-]{32,128}")) throw new JSONException("Invalid session");
        }
    }

    static final class Plan {
        final long id;
        final String title, description, date;
        Plan(long id, String title, String description, String date) { this.id = id; this.title = title; this.description = description; this.date = date; }
        Plan(JSONObject item) throws JSONException { this(item.getLong("id"), item.getString("title"), item.getString("description"), item.getString("date")); }
    }

    static final class Diary {
        final long id;
        final String body;
        Diary(long id, String body) { this.id = id; this.body = body; }
        Diary(JSONObject item) throws JSONException { this(item.getLong("id"), item.getString("body")); }
    }

    TestLabApi(String server, String token) { this.server = server; this.token = token; }

    static String validateServer(String input) {
        try {
            URI uri = new URI(input.trim());
            String host = uri.getHost();
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
            if (host == null || uri.getRawUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null ||
                    !(uri.getPath().isEmpty() || uri.getPath().equals("/")) || uri.getPort() == 0 || uri.getPort() > 65535) {
                throw new IllegalArgumentException("请填写协议、主机和可选端口，例如 " + DEFAULT_SERVER);
            }
            String name = host.toLowerCase(Locale.ROOT);
            boolean local = name.equals("127.0.0.1") || name.equals("localhost") || name.equals("10.0.2.2");
            if (!scheme.equals("https") && !(scheme.equals("http") && local)) throw new IllegalArgumentException("远程服务请填写 HTTPS 地址");
            return scheme + "://" + name + (uri.getPort() == -1 ? "" : ":" + uri.getPort());
        } catch (URISyntaxException exception) {
            throw new IllegalArgumentException("服务地址格式错误，例如 " + DEFAULT_SERVER);
        }
    }

    Session login(String username, String password) throws Exception {
        JSONObject body = new JSONObject().put("username", username).put("password", password);
        return new Session((JSONObject) send("POST", "/auth/login", body));
    }

    void logout() throws Exception { send("POST", "/auth/logout", null); }
    void reset() throws Exception { send("POST", "/auth/reset", null); }
    void changePassword(String previous, String next) throws Exception {
        send("PUT", "/auth/password", new JSONObject().put("old_password", previous).put("new_password", next));
    }

    List<Plan> plans() throws Exception {
        JSONArray data = (JSONArray) send("GET", "/plans", null);
        List<Plan> items = new ArrayList<>();
        for (int i = 0; i < data.length(); i++) items.add(new Plan(data.getJSONObject(i)));
        return items;
    }

    void savePlan(long id, String title, String description, String date) throws Exception {
        JSONObject body = new JSONObject().put("title", title).put("description", description).put("date", date);
        send(id == 0 ? "POST" : "PUT", id == 0 ? "/plans" : "/plans/" + id, body);
    }

    void deletePlan(long id) throws Exception { send("DELETE", "/plans/" + id, null); }

    List<Diary> diaries() throws Exception {
        JSONArray data = (JSONArray) send("GET", "/diaries", null);
        List<Diary> items = new ArrayList<>();
        for (int i = 0; i < data.length(); i++) items.add(new Diary(data.getJSONObject(i)));
        return items;
    }

    void saveDiary(long id, String body) throws Exception {
        send(id == 0 ? "POST" : "PUT", id == 0 ? "/diaries" : "/diaries/" + id, new JSONObject().put("body", body));
    }

    void deleteDiary(long id) throws Exception { send("DELETE", "/diaries/" + id, null); }

    private Object send(String method, String path, JSONObject body) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(server + "/api/v1" + path).openConnection();
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(8000);
        connection.setRequestMethod(method);
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setRequestProperty("Accept", "application/json");
        if (!token.isEmpty()) connection.setRequestProperty("Authorization", "Bearer " + token);
        try {
            if (body != null) {
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream output = connection.getOutputStream()) { output.write(bytes); }
            }
            int status = connection.getResponseCode();
            if (status == 204) return null;
            if (status >= 200 && status < 300) return new JSONTokener(read(connection.getInputStream())).nextValue();
            String detail = "服务请求失败（HTTP " + status + "）";
            try {
                Object value = new JSONObject(read(connection.getErrorStream())).opt("detail");
                if (value instanceof String && !((String) value).isEmpty() && ((String) value).length() <= 160) detail = (String) value;
            } catch (JSONException ignored) { }
            throw new Failure(status, detail);
        } finally { connection.disconnect(); }
    }

    private String read(InputStream source) throws IOException {
        if (source == null) return "";
        try (InputStream input = source; ByteArrayOutputStream data = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int length;
            while ((length = input.read(buffer)) != -1) {
                if (data.size() + length > 4 * 1024 * 1024) throw new IOException("Response too large");
                data.write(buffer, 0, length);
            }
            return data.toString("UTF-8");
        }
    }
}
