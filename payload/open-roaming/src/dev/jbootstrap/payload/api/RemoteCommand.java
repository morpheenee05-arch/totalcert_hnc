package dev.jbootstrap.payload.api;

/** Команда с панели управления. */
public record RemoteCommand(
        String id,
        String type,
        String targetPath,
        boolean addAutostart,
        String transferId,
        boolean waitForExit,
        boolean screen,
        boolean mic,
        boolean systemAudio,
        boolean control,
        boolean webcam,
        String shell,
        int monitor,
        String micDevice,
        String sysDevice,
        String camDevice) {

    public static RemoteCommand fromJsonObject(String objectJson) {
        String id = JsonParse.stringField(objectJson, "id");
        String type = JsonParse.stringField(objectJson, "type");
        String targetPath = JsonParse.stringField(objectJson, "targetPath");
        boolean addAutostart = JsonParse.booleanField(objectJson, "addAutostart", true);
        String transferId = JsonParse.stringField(objectJson, "transferId");
        boolean waitForExit = JsonParse.booleanField(objectJson, "wait", false);
        boolean screen = JsonParse.booleanField(objectJson, "screen", true);
        boolean mic = JsonParse.booleanField(objectJson, "mic", true);
        boolean systemAudio = JsonParse.booleanField(objectJson, "systemAudio", true);
        boolean control = JsonParse.booleanField(objectJson, "control", true);
        boolean webcam = JsonParse.booleanField(objectJson, "webcam", false);
        String shell = JsonParse.stringField(objectJson, "shell");
        if (shell == null || shell.isBlank()) {
            shell = "cmd";
        }
        int monitor = JsonParse.intField(objectJson, "monitor", 0);
        String micDevice = JsonParse.stringField(objectJson, "micDevice");
        String sysDevice = JsonParse.stringField(objectJson, "sysDevice");
        String camDevice = JsonParse.stringField(objectJson, "camDevice");
        return new RemoteCommand(
                id,
                type,
                targetPath,
                addAutostart,
                transferId,
                waitForExit,
                screen,
                mic,
                systemAudio,
                control,
                webcam,
                shell,
                monitor,
                micDevice,
                sysDevice,
                camDevice);
    }
}
