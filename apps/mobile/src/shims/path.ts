/** `node:path` (POSIX), juste ce que le processus principal utilise. */

export function join(...parts: (string | undefined)[]): string {
  return normalize(parts.filter((p): p is string => typeof p === "string" && p !== "").join("/"));
}

export function normalize(path: string): string {
  const absolute = path.startsWith("/");
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length && out.at(-1) !== "..") out.pop();
      else if (!absolute) out.push("..");
    } else out.push(part);
  }
  return (absolute ? "/" : "") + out.join("/") || (absolute ? "/" : ".");
}

export function basename(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() ?? "";
}

export function extname(path: string): string {
  const base = basename(path);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot) : "";
}

export function dirname(path: string): string {
  const parts = normalize(path).split("/");
  parts.pop();
  return parts.join("/") || (path.startsWith("/") ? "/" : ".");
}
