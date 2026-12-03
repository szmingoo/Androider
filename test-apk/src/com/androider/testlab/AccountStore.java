package com.androider.testlab;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class AccountStore {
    private static final String KEY_ALIAS = "testlab-server-session";
    private final SharedPreferences session, profile;
    private String token = "", username = "";

    AccountStore(Context context) {
        session = context.getSharedPreferences("testlab_server", Context.MODE_PRIVATE);
        profile = context.getSharedPreferences("test_account", Context.MODE_PRIVATE);
        String saved = session.getString("session", "");
        if (!saved.isEmpty()) {
            try {
                String[] parts = saved.split(":", 2);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
                cipher.updateAAD(server().getBytes(StandardCharsets.UTF_8));
                token = new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
                username = session.getString("username", "test");
            } catch (Exception unavailable) { logout(); }
        }
    }

    String server() { return session.getString("server", TestLabApi.DEFAULT_SERVER); }
    void setServer(String value) {
        if (server().equals(value)) return;
        logout();
        session.edit().putString("server", value).apply();
    }

    boolean loggedIn() { return !token.isEmpty(); }
    String token() { return token; }
    String username() { return username; }

    void login(TestLabApi.Session value) {
        username = value.username; token = value.token;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            cipher.updateAAD(server().getBytes(StandardCharsets.UTF_8));
            String iv = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP);
            String encrypted = Base64.encodeToString(cipher.doFinal(token.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
            session.edit().putString("session", iv + ":" + encrypted).putString("username", username).apply();
        } catch (Exception unavailable) {
            // An unavailable Android Keystore limits the session to this process.
            session.edit().remove("session").remove("username").apply();
        }
    }

    void logout() {
        token = ""; username = "";
        session.edit().remove("session").remove("username").apply();
    }

    String avatar() { return profile.getString("avatar", "blue"); }
    void setAvatar(String avatar) { profile.edit().putString("avatar", avatar).apply(); }
    void resetAvatar() { profile.edit().remove("avatar").apply(); }

    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore"); store.load(null);
        SecretKey existing = (SecretKey) store.getKey(KEY_ALIAS, null);
        if (existing != null) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }
}
