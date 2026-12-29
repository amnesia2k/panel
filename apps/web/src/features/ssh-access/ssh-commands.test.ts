import { describe, expect, it } from "vitest";
import { agentCommands, detectComputer, hostBlock, keygenCommand, keyFileName, sshCommand } from "./ssh-commands";

describe("ssh commands", () => {
  it("picks the computer from the browser", () => {
    expect(detectComputer("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
    expect(detectComputer("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)")).toBe("mac");
    expect(detectComputer("Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
  });

  it("fills in ssh-keygen and the agent for each system", () => {
    const file = keyFileName(true, "Web 1");
    expect(file).toBe("id_ed25519_web-1");
    expect(keygenCommand("windows", "alice@web-1", file)).toBe('ssh-keygen -t ed25519 -C "alice@web-1" -f $env:USERPROFILE\\.ssh\\id_ed25519_web-1');
    expect(keygenCommand("linux", 'a"b', "id_ed25519")).toBe('ssh-keygen -t ed25519 -C "ab" -f ~/.ssh/id_ed25519');
    expect(agentCommands("mac", "id_ed25519")).toEqual(["ssh-add --apple-use-keychain ~/.ssh/id_ed25519"]);
    expect(agentCommands("windows", "id_ed25519")).toHaveLength(2);
  });

  it("adds -p and -i only when needed", () => {
    expect(sshCommand("linux", { user: "alice", host: "203.0.113.5", port: 22 })).toBe("ssh alice@203.0.113.5");
    expect(sshCommand("windows", { user: "alice", host: "web.example.com", port: 2222, fileName: "id_ed25519_web" })).toBe(
      "ssh -p 2222 -i $env:USERPROFILE\\.ssh\\id_ed25519_web alice@web.example.com",
    );
  });

  it("builds a Host block with IdentitiesOnly", () => {
    expect(hostBlock("Web 1", { user: "alice", host: "203.0.113.5", port: 2222, fileName: "id_ed25519_web-1" })).toBe(
      "Host web-1\n    HostName 203.0.113.5\n    User alice\n    Port 2222\n    IdentityFile ~/.ssh/id_ed25519_web-1\n    IdentitiesOnly yes\n",
    );
  });
});
