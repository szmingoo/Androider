package com.androider.testlab;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.content.res.ColorStateList;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.util.AtomicFile;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final int BG = Color.rgb(246,247,251), INK = Color.rgb(36,43,65), MUTED = Color.rgb(135,144,166), BRAND = Color.rgb(98,113,232), BORDER = Color.rgb(230,233,242), RED = Color.rgb(202,78,98);
    private static final int PICK_AVATAR = 31;
    private AccountStore account;
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private LinearLayout root;
    private String screen = "login", editorDate = "", originalTitle = "", originalDescription = "", originalDate = "", originalDiary = "";
    private long editingId, diaryId;
    private EditText titleField, descriptionField, diaryField;
    private Button dateButton;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().setStatusBarColor(BG); getWindow().setNavigationBarColor(Color.WHITE);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | (Build.VERSION.SDK_INT >= 26 ? View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0));
        account = new AccountStore(this);
        if (!account.loggedIn()) { showLogin(); return; }
        String previous = saved == null ? "plans" : saved.getString("screen", "plans");
        if ("profile".equals(previous)) showProfile();
        else if ("diary".equals(previous)) showDiary();
        else if ("diary-editor".equals(previous)) {
            long id = saved.getLong("diaryId");
            showDiaryEditor(id == 0 ? null : new TestLabApi.Diary(id, saved.getString("originalDiary", "")));
            diaryField.setText(saved.getString("diaryDraft", ""));
        }
        else if ("password".equals(previous)) showPassword();
        else if ("editor".equals(previous)) {
            long id = saved.getLong("editingId");
            showEditor(id == 0 ? null : new TestLabApi.Plan(id, saved.getString("originalTitle", ""), saved.getString("originalDescription", ""), saved.getString("originalDate", today())));
            titleField.setText(saved.getString("title", "")); descriptionField.setText(saved.getString("description", ""));
            editorDate = saved.getString("date", today()); dateButton.setText(editorDate);
        } else showPlans();
    }
    @Override public void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state); state.putString("screen", screen);
        if ("editor".equals(screen)) {
            state.putLong("editingId", editingId); state.putString("title", titleField.getText().toString()); state.putString("description", descriptionField.getText().toString()); state.putString("date", editorDate);
            state.putString("originalTitle", originalTitle); state.putString("originalDescription", originalDescription); state.putString("originalDate", originalDate);
        } else if ("diary-editor".equals(screen)) {
            state.putLong("diaryId", diaryId); state.putString("originalDiary", originalDiary); state.putString("diaryDraft", diaryField.getText().toString());
        }
    }
    @Override public void onDestroy() { network.shutdownNow(); super.onDestroy(); }

    private interface Request<T> { T run(TestLabApi api) throws Exception; }
    private interface Change { void run(TestLabApi api) throws Exception; }
    private interface Result<T> { void accept(T value); }

    private <T> void request(Button control, Request<T> work, Result<T> success, Result<String> failed) {
        LinearLayout page = root;
        TestLabApi api = new TestLabApi(account.server(), account.token());
        if (control != null) control.setEnabled(false);
        network.execute(() -> {
            try {
                T result = work.run(api);
                runOnUiThread(() -> {
                    if (root != page || isFinishing() || isDestroyed()) return;
                    if (control != null) control.setEnabled(true);
                    success.accept(result);
                });
            } catch (Exception cause) {
                runOnUiThread(() -> {
                    if (root != page || isFinishing() || isDestroyed()) return;
                    if (control != null) control.setEnabled(true);
                    if (cause instanceof TestLabApi.Failure) {
                        TestLabApi.Failure failure = (TestLabApi.Failure) cause;
                        if (failure.status == 401 && account.loggedIn()) {
                            account.logout(); showLogin(); toast("登录已失效，请重新登录");
                        } else failed.accept(failure.getMessage());
                    } else if (cause instanceof java.io.IOException) {
                        failed.accept("无法连接服务，请检查服务地址和网络后重试");
                    } else failed.accept("服务响应不符合预期，请重试");
                });
            }
        });
    }

    private void change(Button control, Change operation, Runnable success, Result<String> failed) {
        request(control, api -> { operation.run(api); return null; }, result -> success.run(), failed);
    }

    private void listError(LinearLayout content, String message, Runnable retry) {
        content.removeAllViews();
        LinearLayout panel = card(content, 0);
        add(panel, text(message, 14, RED, false), 0);
        Button again = button("重新加载", View.NO_ID, false);
        again.setOnClickListener(view -> retry.run());
        add(panel, again, 12);
    }
    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private String today() { return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Calendar.getInstance().getTime()); }
    private LinearLayout vertical() { LinearLayout view = new LinearLayout(this); view.setOrientation(LinearLayout.VERTICAL); return view; }
    private LinearLayout horizontal() { LinearLayout view = new LinearLayout(this); view.setOrientation(LinearLayout.HORIZONTAL); view.setGravity(Gravity.CENTER_VERTICAL); return view; }
    private GradientDrawable shape(int color, float radius, int stroke) {
        GradientDrawable drawable = new GradientDrawable(); drawable.setColor(color); drawable.setCornerRadius(dp(radius)); if (stroke != 0) drawable.setStroke(dp(1), stroke); return drawable;
    }
    private TextView text(String content, int size, int color, boolean bold) {
        TextView view = new TextView(this); view.setText(content); view.setTextSize(size); view.setTextColor(color); view.setLineSpacing(dp(3), 1);
        if (bold) view.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        view.setIncludeFontPadding(false); return view;
    }
    private void gap(LinearLayout parent, int height) { View gap = new View(this); parent.addView(gap, new LinearLayout.LayoutParams(1, dp(height))); }
    private void add(LinearLayout parent, View child, int top) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT); params.topMargin = dp(top); parent.addView(child, params);
    }
    private Button button(String title, int id, boolean primary) {
        Button view = new Button(this); view.setText(title); view.setId(id); view.setTextSize(15); view.setAllCaps(false); view.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        view.setTextColor(primary ? Color.WHITE : BRAND); view.setMinHeight(0); view.setMinimumHeight(0); view.setPadding(dp(16), dp(13), dp(16), dp(13));
        view.setStateListAnimator(null); view.setElevation(0); view.setBackground(new RippleDrawable(ColorStateList.valueOf(primary ? 0x30ffffff : 0x156271e8), shape(primary ? BRAND : Color.WHITE, 13, primary ? 0 : BORDER), null));
        return view;
    }
    private void begin(String name) {
        screen = name; root = vertical(); root.setBackgroundColor(BG);
        int width = getResources().getConfiguration().screenWidthDp;
        int side = Math.max(20, (width - 540) / 2);
        root.setPadding(dp(side), dp(12), dp(side), 0); setContentView(root);
    }
    private LinearLayout scrolling() {
        ScrollView scroll = new ScrollView(this); scroll.setFillViewport(true); scroll.setClipToPadding(false); scroll.setVerticalScrollBarEnabled(false);
        root.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        LinearLayout content = vertical(); content.setPadding(0, 0, 0, dp(24)); scroll.addView(content); return content;
    }
    private void pageHeader(String title, String subtitle) {
        LinearLayout header = vertical(); header.setPadding(0, dp(14), 0, dp(23));
        TextView brand = text("ANDROIDER  /  TEST LAB", 10, MUTED, true); brand.setLetterSpacing(.16f); add(header, brand, 0);
        TextView heading = text(title, 29, INK, true); heading.setId(R.id.screen_title); add(header, heading, 10); if (subtitle != null) add(header, text(subtitle, 13, MUTED, false), 8); add(root, header, 0);
    }
    private void formHeader(String title, Runnable back) {
        LinearLayout header = horizontal(); header.setPadding(0, dp(7), 0, dp(22));
        Button cancel = button("‹ 返回", R.id.cancel_button, false); cancel.setTextSize(13); cancel.setOnClickListener(view -> back.run());
        header.addView(cancel, new LinearLayout.LayoutParams(dp(84), dp(43)));
        TextView heading = text(title, 22, INK, true); heading.setId(R.id.screen_title);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1); params.leftMargin = dp(16); header.addView(heading, params); add(root, header, 0);
    }
    private LinearLayout card(LinearLayout parent, int top) {
        LinearLayout view = vertical(); view.setPadding(dp(20), dp(20), dp(20), dp(20)); view.setBackground(shape(Color.WHITE, 18, BORDER)); add(parent, view, top); return view;
    }
    private EditText field(LinearLayout parent, String label, String placeholder, int id, boolean password, int lines, int max) {
        add(parent, text(label, 13, INK, true), 19);
        EditText input = new EditText(this); input.setId(id); input.setTextSize(15); input.setTextColor(INK); input.setHintTextColor(Color.rgb(177,184,201)); input.setHint(placeholder);
        input.setPadding(dp(15), dp(14), dp(15), dp(14)); input.setBackground(shape(Color.rgb(250,251,254), 12, BORDER));
        input.setInputType(password ? InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD : InputType.TYPE_CLASS_TEXT | (lines > 1 ? InputType.TYPE_TEXT_FLAG_MULTI_LINE : InputType.TYPE_TEXT_FLAG_CAP_SENTENCES));
        input.setSingleLine(lines == 1); if (lines > 1) { input.setMinLines(lines); input.setMaxLines(8); input.setGravity(Gravity.TOP | Gravity.START); }
        if (max > 0) input.setFilters(new InputFilter[]{new InputFilter.LengthFilter(max)});
        add(parent, input, 9); return input;
    }
    private TextView errorView(LinearLayout parent, int id) {
        TextView error = text("", 13, RED, false); error.setId(id); error.setPadding(dp(13), dp(11), dp(13), dp(11)); error.setBackground(shape(0xfffff0f3, 10, 0)); add(parent, error, 15); error.setVisibility(View.GONE); return error;
    }
    private void error(TextView view, String message) { view.setText(message); view.setVisibility(View.VISIBLE); hideKeyboard(); }
    private void hideKeyboard() { View focused = getCurrentFocus(); if (focused != null) ((InputMethodManager)getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(focused.getWindowToken(), 0); }
    private void toast(String message) { Toast.makeText(this, message, Toast.LENGTH_SHORT).show(); }
    private void navigation() {
        LinearLayout bar = horizontal(); bar.setPadding(dp(7), dp(7), dp(7), dp(7)); bar.setBackground(shape(Color.WHITE, 17, BORDER));
        navButton(bar, "▤  计划", R.id.nav_plan, "plans", this::showPlans);
        navButton(bar, "日记", R.id.nav_diary, "diary", this::showDiary);
        navButton(bar, "○  我的", R.id.nav_profile, "profile", this::showProfile);
        add(root, bar, 0); gap(root, 14);
    }

    private void navButton(LinearLayout bar, String label, int id, String destination, Runnable open) {
        Button tab = button(label, id, false);
        boolean selected = screen.equals(destination);
        tab.setTextColor(selected ? BRAND : MUTED);
        tab.setBackground(shape(selected ? 0xffeff1ff : Color.WHITE, 11, 0));
        tab.setSelected(selected);
        tab.setOnClickListener(view -> open.run());
        bar.addView(tab, new LinearLayout.LayoutParams(0, dp(49), 1));
    }

    private void showLogin() {
        begin("login"); LinearLayout content = scrolling(); gap(content, 37);
        ImageView logo = new ImageView(this); logo.setImageResource(R.drawable.ic_launcher); logo.setContentDescription("计划测试台图标"); content.addView(logo, new LinearLayout.LayoutParams(dp(66), dp(66)));
        add(content, text("欢迎回来", 34, INK, true), 25); add(content, text("登录计划测试台，开始一次完整的测试。", 14, MUTED, false), 11);
        LinearLayout form = card(content, 31); add(form, text("账号登录", 19, INK, true), 0);
        EditText username = field(form, "账号", "请输入账号", R.id.login_username, false, 1, 40);
        username.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
        EditText password = field(form, "密码", "请输入密码", R.id.login_password, true, 1, 40);
        TextView error = errorView(form, R.id.login_error); Button login = button("登录", R.id.login_button, true); add(form, login, 24);
        login.setOnClickListener(view -> {
            String user = username.getText().toString().trim(), pass = password.getText().toString();
            if (user.isEmpty() || pass.isEmpty()) { error(error, "请输入账号和密码"); return; }
            hideKeyboard(); error.setVisibility(View.GONE);
            request(login, api -> api.login(user, pass), session -> { account.login(session); showPlans(); }, message -> error(error, message));
        });
        LinearLayout hint = card(content, 18); add(hint, text("测试账号", 12, BRAND, true), 0); add(hint, text("账号：test     初始密码：123456", 14, INK, false), 9); add(hint, text("修改密码后请使用新密码。恢复初始数据可重置账号。", 11, MUTED, false), 8);
        LinearLayout serverPanel = card(content, 16); add(serverPanel, text(account.server(), 12, MUTED, false), 0);
        Button configure = button("服务地址", R.id.server_address_button, false); add(serverPanel, configure, 10);
        configure.setOnClickListener(view -> configureServer());
        root.setFocusableInTouchMode(true); root.requestFocus();
    }

    private void configureServer() {
        LinearLayout content = vertical(); content.setPadding(dp(22), 0, dp(22), 0);
        EditText address = field(content, "FastAPI 服务地址", TestLabApi.DEFAULT_SERVER, R.id.server_address, false, 1, 2048);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setText(account.server()); address.setSelection(address.length());
        add(content, text("本机测试可使用 ADB 反向转发。远程服务请使用 HTTPS。", 12, MUTED, false), 12);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("服务地址").setView(content)
            .setNegativeButton("取消", null).setPositiveButton("保存", null).create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            if (!"login".equals(screen)) { dialog.dismiss(); return; }
            try { account.setServer(TestLabApi.validateServer(address.getText().toString())); dialog.dismiss(); showLogin(); }
            catch (IllegalArgumentException invalid) { address.setError(invalid.getMessage()); }
        }));
        dialog.show();
    }

    private void showPlans() {
        begin("plans"); pageHeader("计划", "让每一个安排，都有清晰的下一步。");
        LinearLayout content = scrolling(); add(content, text("正在读取计划…", 14, MUTED, false), 8); navigation();
        request(null, TestLabApi::plans, items -> renderPlans(content, items), message -> listError(content, message, this::showPlans));
    }

    private void renderPlans(LinearLayout content, List<TestLabApi.Plan> items) {
        content.removeAllViews();
        LinearLayout summary = horizontal(); TextView count = text("共 " + items.size() + " 个计划", 14, MUTED, false); summary.addView(count, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        Button add = button("＋ 新建计划", R.id.add_plan_button, true); add.setTextSize(13); add.setOnClickListener(view -> showEditor(null)); summary.addView(add); add(content, summary, 2);
        LinearLayout list = vertical(); list.setId(R.id.plan_list); add(content, list, 17);
        if (items.isEmpty()) {
            LinearLayout empty = card(list, 0); empty.setGravity(Gravity.CENTER_HORIZONTAL); empty.setPadding(dp(20), dp(64), dp(20), dp(64));
            ImageView icon = new ImageView(this); icon.setImageResource(R.drawable.ic_launcher); empty.addView(icon, new LinearLayout.LayoutParams(dp(62), dp(62)));
            add(empty, text("还没有计划", 19, INK, true), 24); TextView hint = text("点击“新建计划”，记录你的第一个安排。", 13, MUTED, false); hint.setGravity(Gravity.CENTER); add(empty, hint, 11);
        }
        for (TestLabApi.Plan item : items) {
            LinearLayout entry = card(list, 0); TextView title = text(item.title, 19, INK, true); add(entry, title, 0);
            if (!item.description.isEmpty()) add(entry, text(item.description, 14, MUTED, false), 11);
            TextView date = text("日期  " + item.date, 12, BRAND, false); add(entry, date, 16);
            LinearLayout actions = horizontal(); Button edit = button("编辑", R.id.plan_edit, false), delete = button("删除", R.id.plan_delete, false);
            edit.setContentDescription("编辑计划：" + item.title); delete.setContentDescription("删除计划：" + item.title); delete.setTextColor(RED);
            actions.addView(edit, new LinearLayout.LayoutParams(0, dp(43), 1)); LinearLayout.LayoutParams removeParams = new LinearLayout.LayoutParams(0, dp(43), 1); removeParams.leftMargin = dp(10); actions.addView(delete, removeParams); add(entry, actions, 18);
            edit.setOnClickListener(view -> showEditor(item)); delete.setOnClickListener(view -> new AlertDialog.Builder(this).setTitle("删除计划").setMessage("确定删除“" + item.title + "”吗？删除后无法恢复。")
                .setNegativeButton("取消", null).setPositiveButton("删除", (dialog, which) -> change(delete, api -> api.deletePlan(item.id), () -> { showPlans(); toast("计划已删除"); }, this::toast)).show()); gap(list, 15);
        }
    }
    private void showEditor(TestLabApi.Plan plan) {
        begin("editor"); editingId = plan == null ? 0 : plan.id;
        originalTitle = plan == null ? "" : plan.title; originalDescription = plan == null ? "" : plan.description; originalDate = plan == null ? today() : plan.date; editorDate = originalDate;
        formHeader(plan == null ? "新建计划" : "编辑计划", this::leaveEditor);
        LinearLayout content = scrolling(); LinearLayout form = card(content, 0);
        add(form, text("计划信息", 18, INK, true), 0); add(form, text("清楚记录要做的事，之后可以随时编辑。", 12, MUTED, false), 9);
        titleField = field(form, "计划标题 *", "例如：完成登录功能测试", R.id.plan_title, false, 1, 50); titleField.setText(originalTitle);
        descriptionField = field(form, "计划内容", "补充具体步骤或备注（可选）", R.id.plan_description, false, 4, 500); descriptionField.setText(originalDescription);
        add(form, text("计划日期", 13, INK, true), 20); dateButton = button(editorDate, R.id.plan_date, false); dateButton.setGravity(Gravity.START | Gravity.CENTER_VERTICAL); add(form, dateButton, 9);
        dateButton.setOnClickListener(view -> {
            String[] parts = editorDate.split("-"); DatePickerDialog dialog = new DatePickerDialog(this, (picker, year, month, day) -> { editorDate = String.format(Locale.US, "%04d-%02d-%02d", year, month + 1, day); dateButton.setText(editorDate); }, Integer.parseInt(parts[0]), Integer.parseInt(parts[1]) - 1, Integer.parseInt(parts[2])); dialog.show();
        });
        TextView error = errorView(form, R.id.plan_error); Button save = button("保存计划", R.id.save_plan_button, true); add(form, save, 25);
        save.setOnClickListener(view -> {
            String title = titleField.getText().toString().trim(), description = descriptionField.getText().toString().trim();
            if (title.isEmpty()) { error(error, "请输入计划标题"); return; }
            long id = editingId;
            String date = editorDate;
            hideKeyboard(); error.setVisibility(View.GONE);
            change(save, api -> api.savePlan(id, title, description, date), () -> { showPlans(); toast(id == 0 ? "计划创建成功" : "计划修改成功"); }, message -> error(error, message));
        });
        add(content, text("标题最多 50 字，内容最多 500 字；日期可选择过去或未来。", 11, MUTED, false), 16);
    }
    private void leaveEditor() {
        if (!titleField.getText().toString().equals(originalTitle) || !descriptionField.getText().toString().equals(originalDescription) || !editorDate.equals(originalDate)) {
            new AlertDialog.Builder(this).setTitle("放弃未保存的修改？").setMessage("返回后，本次修改不会保存。")
                .setNegativeButton("继续编辑", null).setPositiveButton("放弃修改", (dialog, which) -> { hideKeyboard(); showPlans(); }).show();
        } else { hideKeyboard(); showPlans(); }
    }

    private void showDiary() {
        begin("diary");
        pageHeader("日记", null);
        LinearLayout content = scrolling();
        add(content, text("正在读取日记…", 14, MUTED, false), 8); navigation();
        request(null, TestLabApi::diaries, items -> renderDiaries(content, items), message -> listError(content, message, this::showDiary));
    }

    private void renderDiaries(LinearLayout content, List<TestLabApi.Diary> diaries) {
        content.removeAllViews();
        Button create = button("＋ 新建日记", R.id.add_diary_button, true);
        create.setOnClickListener(view -> showDiaryEditor(null));
        add(content, create, 0);

        if (diaries.isEmpty()) add(card(content, 16), text("还没有日记", 15, MUTED, false), 0);
        for (TestLabApi.Diary item : diaries) {
            String preview = item.body.substring(0, item.body.offsetByCodePoints(0, Math.min(30, item.body.codePointCount(0, item.body.length()))));
            LinearLayout entry = card(content, 12);
            TextView body = text(preview, 16, INK, false);
            body.setId(R.id.diary_preview);
            add(entry, body, 0);
            Button edit = button("编辑", R.id.diary_edit, false), delete = button("删除", R.id.diary_delete, false);
            edit.setContentDescription("编辑日记：" + preview); delete.setContentDescription("删除日记：" + preview); delete.setTextColor(RED);
            LinearLayout actions = horizontal(); actions.addView(edit, new LinearLayout.LayoutParams(0, dp(43), 1));
            LinearLayout.LayoutParams removeParams = new LinearLayout.LayoutParams(0, dp(43), 1); removeParams.leftMargin = dp(10);
            actions.addView(delete, removeParams); add(entry, actions, 16);
            edit.setOnClickListener(view -> showDiaryEditor(item));
            delete.setOnClickListener(view -> new AlertDialog.Builder(this).setTitle("删除日记").setMessage("确定删除这篇日记吗？删除后无法恢复。")
                .setNegativeButton("取消", null).setPositiveButton("删除", (dialog, which) -> change(delete, api -> api.deleteDiary(item.id), () -> { showDiary(); toast("日记已删除"); }, this::toast)).show());
        }
    }

    private void showDiaryEditor(TestLabApi.Diary diary) {
        begin("diary-editor");
        diaryId = diary == null ? 0 : diary.id;
        originalDiary = diary == null ? "" : diary.body;
        formHeader(diaryId == 0 ? "新建日记" : "编辑日记", this::leaveDiaryEditor);
        LinearLayout form = card(scrolling(), 0);
        diaryField = field(form, "日记内容", "写下今天的事", R.id.diary_body, false, 5, 10000);
        diaryField.setText(originalDiary);
        TextView error = errorView(form, R.id.diary_error);
        Button save = button("保存日记", R.id.save_diary_button, true);
        add(form, save, 22);
        save.setOnClickListener(view -> {
            String body = diaryField.getText().toString();
            if (body.trim().isEmpty()) { error(error, "请输入日记内容"); return; }
            long id = diaryId;
            hideKeyboard(); error.setVisibility(View.GONE);
            change(save, api -> api.saveDiary(id, body), () -> { showDiary(); toast("日记已保存"); }, message -> error(error, message));
        });
    }

    private void leaveDiaryEditor() {
        if (diaryField.getText().toString().equals(originalDiary)) { hideKeyboard(); showDiary(); return; }
        new AlertDialog.Builder(this).setTitle("放弃未保存的日记？")
            .setNegativeButton("继续编辑", null).setPositiveButton("放弃", (dialog, which) -> { hideKeyboard(); showDiary(); }).show();
    }
    private int avatarColor(String name) {
        switch (name) { case "green": return 0xff43b799; case "orange": return 0xffefa04d; case "pink": return 0xffdc7daa; case "purple": return 0xff9c7ce3; default: return 0xff718beb; }
    }
    private String avatarName(String name) {
        switch (name) { case "green": return "薄荷绿"; case "orange": return "暖橙色"; case "pink": return "玫瑰粉"; case "purple": return "夜幕紫"; case "photo": return "相册图片"; default: return "天空蓝"; }
    }
    private void showProfile() {
        begin("profile"); pageHeader("我的", "管理你的账号、头像与个人设置。"); LinearLayout content = scrolling();
        LinearLayout profile = card(content, 0); LinearLayout identity = horizontal(); AvatarView avatar = new AvatarView(account.avatar()); avatar.setId(R.id.profile_avatar); avatar.setContentDescription("当前头像：" + avatarName(account.avatar())); identity.addView(avatar, new LinearLayout.LayoutParams(dp(77), dp(77)));
        LinearLayout name = vertical(); LinearLayout.LayoutParams nameParams = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1); nameParams.leftMargin = dp(19); identity.addView(name, nameParams);
        add(name, text(account.username(), 25, INK, true), 0); add(name, text("自动化测试账号", 12, MUTED, false), 8); add(profile, identity, 0);
        TextView currentAvatar = text("当前头像：" + avatarName(account.avatar()), 12, MUTED, false); currentAvatar.setId(R.id.avatar_name); add(profile, currentAvatar, 19);
        Button changeAvatar = button("修改头像", R.id.change_avatar_button, false); add(profile, changeAvatar, 15); changeAvatar.setOnClickListener(view -> chooseAvatar());
        LinearLayout stat = card(content, 17); add(stat, text("我的计划", 12, MUTED, false), 0);
        TextView planCount = text("正在读取…", 21, INK, true); add(stat, planCount, 11);
        request(null, TestLabApi::plans, items -> planCount.setText(items.size() + " 个已保存计划"), message -> planCount.setText("暂时无法读取"));
        LinearLayout options = card(content, 17); add(options, text("账号设置", 13, MUTED, true), 0);
        Button password = button("修改密码", R.id.change_password_button, false); add(options, password, 16); password.setOnClickListener(view -> showPassword());
        Button logout = button("退出登录", R.id.logout_button, false); logout.setTextColor(RED); add(options, logout, 12);
        logout.setOnClickListener(view -> new AlertDialog.Builder(this).setTitle("退出登录").setMessage("退出后需要重新输入账号和密码。")
            .setNegativeButton("取消", null).setPositiveButton("退出", (dialog, which) -> change(logout, TestLabApi::logout, this::finishLogout,
                message -> new AlertDialog.Builder(this).setTitle("服务器退出失败").setMessage(message + "。可以重试，或仅清除本机登录。")
                    .setNegativeButton("返回", null).setPositiveButton("仅退出本机", (notice, action) -> finishLogout()).show())).show());
        LinearLayout testTools = card(content, 17); add(testTools, text("测试工具", 12, MUTED, true), 0); add(testTools, text("恢复会清空当前服务器上的测试账号数据。", 12, MUTED, false), 10);
        Button reset = button("恢复初始测试数据", R.id.reset_data_button, false); add(testTools, reset, 15);
        reset.setOnClickListener(view -> new AlertDialog.Builder(this).setTitle("恢复初始测试数据？").setMessage("将删除当前服务器上此账号的全部计划和日记、恢复服务端初始密码，并退出此账号在其他实例上的登录。")
            .setNegativeButton("取消", null).setPositiveButton("恢复", (dialog, which) -> change(reset, TestLabApi::reset, () -> {
                account.resetAvatar(); new File(getFilesDir(), "avatar.png").delete(); finishLogout(); toast("已恢复初始测试数据");
            }, this::toast)).show());
        add(content, text("计划测试台 v1.0.3 · " + account.server(), 11, MUTED, false), 21); navigation();
    }
    private void finishLogout() { account.logout(); showLogin(); }
    private void chooseAvatar() {
        LinearLayout options = vertical(); options.setPadding(dp(20), dp(8), dp(20), dp(18));
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("选择头像").setView(options).setNegativeButton("取消", null).create();
        String[] names = {"blue", "green", "orange", "pink", "purple"}; int[] ids = {R.id.avatar_option_blue, R.id.avatar_option_green, R.id.avatar_option_orange, R.id.avatar_option_pink, R.id.avatar_option_purple};
        for (int i = 0; i < names.length; i++) {
            final String selected = names[i]; LinearLayout row = horizontal(); row.setId(ids[i]); row.setContentDescription("选择" + avatarName(selected) + "头像"); row.setPadding(dp(10), dp(9), dp(10), dp(9));
            row.setBackground(new RippleDrawable(ColorStateList.valueOf(0x156271e8), shape(Color.WHITE, 12, 0), null)); row.setClickable(true);
            row.addView(new AvatarView(selected), new LinearLayout.LayoutParams(dp(40), dp(40))); TextView label = text(avatarName(selected), 15, INK, false); LinearLayout.LayoutParams labelParams = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1); labelParams.leftMargin = dp(15); row.addView(label, labelParams);
            if (selected.equals(account.avatar())) row.addView(text("✓", 19, BRAND, true)); add(options, row, 3);
            row.setOnClickListener(view -> { account.setAvatar(selected); dialog.dismiss(); showProfile(); toast("头像已更新"); });
        }
        Button gallery = button("从相册选择图片", R.id.avatar_gallery, false); add(options, gallery, 14);
        gallery.setOnClickListener(view -> {
            dialog.dismiss(); Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT); intent.setType("image/*"); intent.addCategory(Intent.CATEGORY_OPENABLE);
            try { startActivityForResult(intent, PICK_AVATAR); } catch (Exception exception) { toast("未找到图片选择器，请使用内置头像"); }
        }); dialog.show();
    }
    private void showPassword() {
        begin("password"); formHeader("修改密码", () -> { hideKeyboard(); showProfile(); }); LinearLayout content = scrolling(); LinearLayout form = card(content, 0);
        add(form, text("设置新密码", 19, INK, true), 0); add(form, text("密码为 6–20 个字符，修改成功后需重新登录。", 12, MUTED, false), 10);
        EditText old = field(form, "原密码", "请输入原密码", R.id.old_password, true, 1, 40);
        EditText next = field(form, "新密码", "请输入 6–20 个字符", R.id.new_password, true, 1, 40);
        EditText confirm = field(form, "确认新密码", "请再次输入新密码", R.id.confirm_password, true, 1, 40);
        TextView error = errorView(form, R.id.password_error); Button save = button("确认修改", R.id.save_password_button, true); add(form, save, 24);
        save.setOnClickListener(view -> {
            String oldValue = old.getText().toString(), newValue = next.getText().toString(), confirmValue = confirm.getText().toString();
            if (oldValue.isEmpty() || newValue.isEmpty() || confirmValue.isEmpty()) { error(error, "请填写完整的密码信息"); return; }
            if (newValue.length() < 6 || newValue.length() > 20 || newValue.trim().isEmpty()) { error(error, "新密码长度应为 6–20 个字符，且不能全为空格"); return; }
            if (!newValue.equals(confirmValue)) { error(error, "两次输入的新密码不一致"); return; }
            if (newValue.equals(oldValue)) { error(error, "新密码不能与原密码相同"); return; }
            hideKeyboard(); error.setVisibility(View.GONE);
            change(save, api -> api.changePassword(oldValue, newValue), () -> {
                account.logout();
                new AlertDialog.Builder(this).setTitle("密码修改成功").setMessage("请使用新密码重新登录。").setCancelable(false).setPositiveButton("去登录", (dialog, which) -> showLogin()).show();
            }, message -> error(error, message));
        });
    }
    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PICK_AVATAR || resultCode != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData(); Bitmap bitmap = null;
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options(); bounds.inJustDecodeBounds = true;
            try (InputStream input = getContentResolver().openInputStream(uri)) { BitmapFactory.decodeStream(input, null, bounds); }
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new IllegalStateException("图片格式无效");
            BitmapFactory.Options options = new BitmapFactory.Options(); options.inSampleSize = 1;
            while (Math.max(bounds.outWidth, bounds.outHeight) / options.inSampleSize > 768) options.inSampleSize *= 2;
            try (InputStream input = getContentResolver().openInputStream(uri)) { bitmap = BitmapFactory.decodeStream(input, null, options); }
            if (bitmap == null) throw new IllegalStateException("图片读取失败");
            AtomicFile file = new AtomicFile(new File(getFilesDir(), "avatar.png")); FileOutputStream output = null;
            try { output = file.startWrite(); if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)) throw new IllegalStateException("图片保存失败"); file.finishWrite(output); }
            catch (Exception exception) { if (output != null) file.failWrite(output); throw exception; }
            account.setAvatar("photo"); showProfile(); toast("头像已更新");
        } catch (Exception exception) { toast("头像更新失败，请选择其他图片"); }
        finally { if (bitmap != null) bitmap.recycle(); }
    }
    @Override public void onBackPressed() {
        if ("editor".equals(screen)) leaveEditor();
        else if ("diary-editor".equals(screen)) leaveDiaryEditor();
        else if ("diary".equals(screen)) showPlans();
        else if ("profile".equals(screen)) showPlans();
        else if ("password".equals(screen)) { hideKeyboard(); showProfile(); }
        else super.onBackPressed();
    }
    private final class AvatarView extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final String name;
        private Bitmap photo;
        AvatarView(String name) {
            super(MainActivity.this); this.name = name;
            if ("photo".equals(name)) photo = BitmapFactory.decodeFile(new File(getFilesDir(), "avatar.png").getAbsolutePath());
        }
        @Override protected void onDraw(Canvas canvas) {
            super.onDraw(canvas); float width = getWidth(), height = getHeight(), diameter = Math.min(width, height), cx = width / 2, cy = height / 2;
            paint.setColor(avatarColor(name)); canvas.drawCircle(cx, cy, diameter / 2, paint);
            if (photo != null) {
                canvas.save(); Path path = new Path(); path.addCircle(cx, cy, diameter / 2, Path.Direction.CW); canvas.clipPath(path);
                float scale = Math.max(diameter / photo.getWidth(), diameter / photo.getHeight()); float w = photo.getWidth() * scale, h = photo.getHeight() * scale;
                canvas.drawBitmap(photo, null, new RectF(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2), paint); canvas.restore();
            } else {
                paint.setColor(Color.WHITE); canvas.drawCircle(cx, cy - diameter * .12f, diameter * .16f, paint);
                canvas.drawRoundRect(cx - diameter * .27f, cy + diameter * .10f, cx + diameter * .27f, cy + diameter * .36f, diameter * .13f, diameter * .13f, paint);
            }
        }
    }
}
