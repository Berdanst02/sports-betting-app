// Zero-token pre-check for Chrome mode: is the Claude extension installed in
// any Chromium browser profile on this machine? Browser agents load ~40k
// tokens of tool definitions before they can even discover the extension is
// missing, so we check the filesystem first.
import fs from "node:fs";
import path from "node:path";

export const CLAUDE_EXTENSION_ID = "fcoeoabgfenejglbffodgkkbkcdhcgfn";

function userDataDirs(): string[] {
  const local = process.env.LOCALAPPDATA ?? "";
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  if (process.platform === "win32") {
    return [
      path.join(local, "Google/Chrome/User Data"),
      path.join(local, "Google/Chrome Beta/User Data"),
      path.join(local, "Microsoft/Edge/User Data"),
      path.join(local, "BraveSoftware/Brave-Browser/User Data"),
    ];
  }
  if (process.platform === "darwin") {
    const as = path.join(home, "Library/Application Support");
    return [path.join(as, "Google/Chrome"), path.join(as, "Microsoft Edge"), path.join(as, "BraveSoftware/Brave-Browser")];
  }
  return [path.join(home, ".config/google-chrome"), path.join(home, ".config/chromium"), path.join(home, ".config/BraveSoftware/Brave-Browser")];
}

export function chromeExtensionInstalled(): { installed: boolean; where?: string } {
  for (const dir of userDataDirs()) {
    let profiles: string[] = [];
    try {
      profiles = fs.readdirSync(dir).filter((p) => p === "Default" || p.startsWith("Profile"));
    } catch {
      continue;
    }
    for (const p of profiles) {
      const ext = path.join(dir, p, "Extensions", CLAUDE_EXTENSION_ID);
      if (fs.existsSync(ext)) return { installed: true, where: `${path.basename(path.dirname(dir)) || dir} / ${p}` };
    }
  }
  return { installed: false };
}
