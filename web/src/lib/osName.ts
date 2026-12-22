const OS_NAME: Readonly<Record<string, string>> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
  ios: "iOS",
  ipados: "iPadOS",
  tvos: "tvOS",
  android: "Android",
  chromeos: "ChromeOS",
  freebsd: "FreeBSD",
  openbsd: "OpenBSD",
};

/** Tailscale이 알려 주는 운영체제 이름("windows", "macOS")을 읽기 좋게. 모르는 것은 그대로, 없으면 "-". */
export function osName(os: string | null | undefined): string {
  const key = (os ?? "").trim();
  return (Object.hasOwn(OS_NAME, key.toLowerCase()) ? OS_NAME[key.toLowerCase()] : key) || "-";
}
