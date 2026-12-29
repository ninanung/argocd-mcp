const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** Credentials may travel over https, or over http when they never leave this computer. */
export function isSafeForCredentials(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && LOCAL_HOSTS.includes(url.hostname));
}
