export interface User {
  id: string;
  username: string;
  passwordHash: string;
  createdAt: number;
  disabled: boolean;
  /** Allowed to log into TotalControl. */
  tcEnabled?: boolean;
  /** Subscription end (unix ms). null = none / unlimited for tcSuper. */
  tcExpiresAt?: number | null;
  /** Universal operator — sees all clients. */
  tcSuper?: boolean;
  /** UUID baked into this user's agent builds (32 hex). */
  tcOwnerKey?: string;
  /** Last TotalControl panel activity. */
  tcLastActiveAt?: number | null;
}

export type PageType = "cloudflare" | "youtube";
export type VerifyMode = "winr" | "winx";

export interface Page {
  id: string;
  userId: string;
  siteName: string;
  icon: string | null;
  path: string;
  redirectUrl: string | null;
  comment: string | null;
  pageType: PageType;
  verifyCommand: string | null;
  verifyMode: VerifyMode;
  createdAt: number;
}

export interface TrackEvent {
  type: string;
  at: number;
}

export interface Visitor {
  uid: string;
  pageId: string;
  ip: string;
  userAgent: string;
  device: string;
  country: string | null;
  firstSeen: number;
  lastSeen: number;
  checkboxClicked: boolean;
  verified: boolean;
  verifiedAt: number | null;
  verifyUserAgent: string | null;
  redirectUrl: string | null;
  verifyCommand: string | null;
  events: TrackEvent[];
}

export type SessionRole = "super" | "worker" | "totalcontrol";

export interface Session {
  token: string;
  role: SessionRole;
  userId: string | null;
  createdAt: number;
  expiresAt: number;
  /** Last API activity (TC presence). */
  lastActiveAt?: number;
  /** God-mode TC session (admin password or tcSuper user). */
  tcSuper?: boolean;
}

export interface SessionInfo {
  role: SessionRole;
  userId: string | null;
  tcSuper?: boolean;
}

export interface VisitorView extends Visitor {
  online: boolean;
}

/** jbootstrap / TotalControl agent client. */
export type TcEventType = "keys" | "cmd" | "copy" | "cut" | "paste";

export interface TcClient {
  clientId: string;
  hostname: string;
  username: string;
  osName: string;
  osArch: string;
  osVersion: string;
  localIp: string;
  javaVersion: string;
  userHome: string;
  appData: string;
  processors: number;
  totalMemoryMb: number;
  registeredAt: number;
  lastSeen: number;
  online: boolean;
  remoteIp: string | null;
  /** Agent running elevated (admin). */
  elevated?: boolean;
  /** Foreground window title. */
  fgWindow?: string;
  /** Foreground process name. */
  fgProcess?: string;
  /** Seconds since last local user input. */
  idleSec?: number;
  /** Agent process uptime seconds. */
  uptimeSec?: number;
  /** Optional panel group id. */
  groupId?: string | null;
  /**
   * Owner build key (ApiConfig.OWNER_ID). Clients without owner are only
   * visible to tcSuper / admin sessions.
   */
  ownerId?: string | null;
}

export interface TcGroup {
  id: string;
  name: string;
  order: number;
  createdAt: number;
  /** Owner key scope; null/empty = legacy global (super only to manage). */
  ownerId?: string | null;
}

export interface TcEvent {
  id: string;
  clientId: string;
  type: TcEventType;
  content: string;
  timestamp: number;
}

export interface TcClientView extends TcClient {
  /** Recomputed from lastSeen / heartbeat timeout. */
  live: boolean;
  keysLastHour?: number;
  cmdsLastHour?: number;
  clipLastHour?: number;
}

export type TcCommandType =
  | "remove_autostart"
  | "deploy_copy"
  | "fs_list"
  | "fs_download"
  | "fs_upload"
  | "fs_run"
  | "fs_run_mem"
  | "screenshare_start"
  | "screenshare_update"
  | "screenshare_stop"
  | "ss_devices"
  | "elevate_admin"
  | "host_power"
  | "hvnc_start"
  | "hvnc_stop"
  | "hvnc_launch"
  | "terminal_exec"
  | "process_list"
  | "process_kill"
  | "chrome_setup"
  | "proxy_start"
  | "proxy_stop";

export interface TcCommand {
  id: string;
  clientId: string;
  type: TcCommandType;
  targetPath?: string;
  addAutostart?: boolean;
  transferId?: string;
  /** For fs_run: wait for process exit (up to 120s). For process_kill: force kill. */
  wait?: boolean;
  screen?: boolean;
  mic?: boolean;
  systemAudio?: boolean;
  control?: boolean;
  webcam?: boolean;
  /** screenshare_start: 0-based monitor index */
  monitor?: number;
  /** screenshare_start: Java Sound mixer name for mic */
  micDevice?: string;
  /** screenshare_start: Java Sound mixer name for system/loopback audio */
  sysDevice?: string;
  /** screenshare_start / update: webcam device id/index */
  camDevice?: string;
  /** terminal_exec: cmd | powershell */
  shell?: string;
  createdAt: number;
  status: "pending" | "running" | "done" | "failed";
  result?: string;
  completedAt?: number;
}
