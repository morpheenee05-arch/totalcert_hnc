package dev.jbootstrap.payload.screenshare;

import java.awt.BorderLayout;
import java.awt.Color;
import java.awt.Cursor;
import java.awt.Dimension;
import java.awt.Font;
import java.awt.GridBagConstraints;
import java.awt.GridBagLayout;
import java.awt.Insets;
import java.awt.event.WindowAdapter;
import java.awt.event.WindowEvent;
import java.util.concurrent.atomic.AtomicReference;

import javax.swing.BorderFactory;
import javax.swing.JButton;
import javax.swing.JCheckBox;
import javax.swing.JDialog;
import javax.swing.JLabel;
import javax.swing.JPanel;
import javax.swing.SwingConstants;
import javax.swing.SwingUtilities;
import javax.swing.UIManager;
import javax.swing.WindowConstants;
import javax.swing.border.EmptyBorder;

/** Окно согласия на демонстрацию экрана / звука / управление. */
public final class ConsentDialog {

    public record Decision(
            boolean accepted,
            boolean screen,
            boolean mic,
            boolean systemAudio,
            boolean control) {}

    private ConsentDialog() {}

    public static Decision ask(
            boolean askScreen, boolean askMic, boolean askSystemAudio, boolean askControl) {
        AtomicReference<Decision> result = new AtomicReference<>(
                new Decision(false, false, false, false, false));
        try {
            SwingUtilities.invokeAndWait(() -> {
                try {
                    UIManager.setLookAndFeel(UIManager.getSystemLookAndFeelClassName());
                } catch (Exception ignored) {
                    /* keep default */
                }
                result.set(showDialog(askScreen, askMic, askSystemAudio, askControl));
            });
        } catch (Exception e) {
            return new Decision(false, false, false, false, false);
        }
        return result.get();
    }

    private static Decision showDialog(
            boolean askScreen, boolean askMic, boolean askSystemAudio, boolean askControl) {
        JDialog dialog = new JDialog((java.awt.Frame) null, "Разрешение на удалённый доступ", true);
        dialog.setDefaultCloseOperation(WindowConstants.DISPOSE_ON_CLOSE);
        dialog.setAlwaysOnTop(true);
        dialog.setResizable(false);

        Color bg = new Color(18, 18, 22);
        Color card = new Color(28, 28, 34);
        Color text = new Color(236, 236, 240);
        Color accent = new Color(220, 70, 70);
        Color ok = new Color(46, 160, 90);

        JPanel root = new JPanel(new BorderLayout(0, 16));
        root.setBackground(bg);
        root.setBorder(new EmptyBorder(22, 24, 20, 24));

        JLabel title = new JLabel("Демонстрация и удалённое управление");
        title.setForeground(text);
        title.setFont(new Font("Segoe UI", Font.BOLD, 17));

        JLabel sub = new JLabel(
                "<html><body style='width:340px;color:#a0a0aa;font-family:Segoe UI;font-size:12px;'>"
                        + "Оператор TotalControl запрашивает доступ к вашему ПК.<br><br>"
                        + "<b style='color:#e8c070'>Важно:</b> при разрешении управления оператор сможет "
                        + "<b>двигать мышью и вводить текст</b> на вашем компьютере, как при удалённом доступе. "
                        + "Экран и звук передаются на сервер только после вашего согласия. "
                        + "Вы можете остановить сессию в любой момент кнопкой «Стоп»."
                        + "</body></html>");

        JPanel checks = new JPanel(new GridBagLayout());
        checks.setOpaque(false);
        GridBagConstraints gc = new GridBagConstraints();
        gc.gridx = 0;
        gc.anchor = GridBagConstraints.WEST;
        gc.insets = new Insets(4, 0, 4, 0);

        JCheckBox cbScreen = check("Экран (изображение рабочего стола)", askScreen, text);
        JCheckBox cbMic = check("Микрофон", askMic, text);
        JCheckBox cbSys = check("Звук с ПК (Stereo Mix / loopback, если есть)", askSystemAudio, text);
        JCheckBox cbCtrl = check("Управление мышью и клавиатурой", askControl, text);
        cbScreen.setEnabled(askScreen);
        cbMic.setEnabled(askMic);
        cbSys.setEnabled(askSystemAudio);
        cbCtrl.setEnabled(askControl);
        if (askScreen) cbScreen.setSelected(true);
        if (askMic) cbMic.setSelected(true);
        if (askSystemAudio) cbSys.setSelected(true);
        if (askControl) cbCtrl.setSelected(true);

        int row = 0;
        if (askScreen) {
            gc.gridy = row++;
            checks.add(cbScreen, gc);
        }
        if (askMic) {
            gc.gridy = row++;
            checks.add(cbMic, gc);
        }
        if (askSystemAudio) {
            gc.gridy = row++;
            checks.add(cbSys, gc);
        }
        if (askControl) {
            gc.gridy = row++;
            checks.add(cbCtrl, gc);
        }

        JPanel head = new JPanel(new BorderLayout(0, 10));
        head.setOpaque(false);
        head.add(title, BorderLayout.NORTH);
        head.add(sub, BorderLayout.CENTER);

        JPanel mid = new JPanel(new BorderLayout());
        mid.setBackground(card);
        mid.setBorder(BorderFactory.createCompoundBorder(
                BorderFactory.createLineBorder(new Color(50, 50, 58)),
                new EmptyBorder(14, 14, 14, 14)));
        mid.add(checks, BorderLayout.CENTER);

        JPanel actions = new JPanel(new GridBagLayout());
        actions.setOpaque(false);
        JButton deny = pill("Отклонить", new Color(40, 40, 48), text);
        JButton allow = pill("Разрешить", ok, Color.WHITE);
        allow.setBackground(accent);

        Decision[] decision = { new Decision(false, false, false, false, false) };

        deny.addActionListener(e -> {
            decision[0] = new Decision(false, false, false, false, false);
            dialog.dispose();
        });
        allow.addActionListener(e -> {
            boolean s = askScreen && cbScreen.isSelected();
            boolean m = askMic && cbMic.isSelected();
            boolean a = askSystemAudio && cbSys.isSelected();
            boolean c = askControl && cbCtrl.isSelected();
            if (!s && !m && !a && !c) {
                decision[0] = new Decision(false, false, false, false, false);
            } else {
                decision[0] = new Decision(true, s, m, a, c);
            }
            dialog.dispose();
        });

        dialog.addWindowListener(new WindowAdapter() {
            @Override
            public void windowClosing(WindowEvent e) {
                decision[0] = new Decision(false, false, false, false, false);
            }
        });

        GridBagConstraints ac = new GridBagConstraints();
        ac.insets = new Insets(0, 0, 0, 10);
        ac.fill = GridBagConstraints.HORIZONTAL;
        ac.weightx = 1;
        actions.add(deny, ac);
        ac.insets = new Insets(0, 0, 0, 0);
        actions.add(allow, ac);

        root.add(head, BorderLayout.NORTH);
        root.add(mid, BorderLayout.CENTER);
        root.add(actions, BorderLayout.SOUTH);

        dialog.setContentPane(root);
        dialog.pack();
        dialog.setSize(Math.max(dialog.getWidth(), 460), dialog.getHeight());
        dialog.setLocationRelativeTo(null);
        dialog.setVisible(true);
        return decision[0];
    }

    private static JCheckBox check(String label, boolean enabled, Color text) {
        JCheckBox box = new JCheckBox(label);
        box.setOpaque(false);
        box.setForeground(text);
        box.setFont(new Font("Segoe UI", Font.PLAIN, 13));
        box.setFocusPainted(false);
        box.setEnabled(enabled);
        return box;
    }

    private static JButton pill(String label, Color bg, Color fg) {
        JButton b = new JButton(label);
        b.setBackground(bg);
        b.setForeground(fg);
        b.setFocusPainted(false);
        b.setBorderPainted(false);
        b.setOpaque(true);
        b.setCursor(Cursor.getPredefinedCursor(Cursor.HAND_CURSOR));
        b.setFont(new Font("Segoe UI", Font.BOLD, 13));
        b.setPreferredSize(new Dimension(140, 40));
        return b;
    }

    public static void showSharingBadge(Runnable onStop) {
        SwingUtilities.invokeLater(() -> {
            JDialog badge = new JDialog((java.awt.Frame) null, "ScreenShare", false);
            badge.setAlwaysOnTop(true);
            badge.setUndecorated(true);
            badge.setDefaultCloseOperation(WindowConstants.DO_NOTHING_ON_CLOSE);

            JPanel p = new JPanel(new BorderLayout(12, 0));
            p.setBackground(new Color(28, 28, 34));
            p.setBorder(BorderFactory.createCompoundBorder(
                    BorderFactory.createLineBorder(new Color(220, 70, 70)),
                    new EmptyBorder(10, 14, 10, 14)));

            JLabel live = new JLabel("● Демонстрация / управление активны");
            live.setForeground(new Color(236, 236, 240));
            live.setFont(new Font("Segoe UI", Font.BOLD, 12));
            live.setHorizontalAlignment(SwingConstants.LEFT);

            JButton stop = new JButton("Стоп");
            stop.setFocusPainted(false);
            stop.setBackground(new Color(220, 70, 70));
            stop.setForeground(Color.WHITE);
            stop.setBorderPainted(false);
            stop.setOpaque(true);
            stop.addActionListener(e -> {
                badge.dispose();
                onStop.run();
            });

            p.add(live, BorderLayout.CENTER);
            p.add(stop, BorderLayout.EAST);
            badge.setContentPane(p);
            badge.pack();
            Dimension screen = java.awt.Toolkit.getDefaultToolkit().getScreenSize();
            badge.setLocation(screen.width - badge.getWidth() - 24, 24);
            badge.setVisible(true);
            // badge is informational only (no attach hook in this build)
        });
    }
}
