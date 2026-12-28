import { describe, expect, it } from "vitest";
import { reviewPaste } from "./terminal-paste";

describe("paste confirmation", () => {
  it("a single safe line pastes straight away", () => {
    expect(reviewPaste("ls -la /var/www")).toEqual({ needsConfirm: false, lines: 1, runsCommands: false, risks: [] });
  });

  it("several lines ask first, since each newline presses Enter", () => {
    const review = reviewPaste("cd /srv\ngit pull\r\nnpm ci\n");
    expect(review.needsConfirm).toBe(true);
    expect(review.lines).toBe(3);
    expect(review.runsCommands).toBe(true);
    expect(review.risks).toEqual([]);
  });

  it("one line ending in a newline asks too: it would run on arrival", () => {
    expect(reviewPaste("echo hi\n")).toMatchObject({ needsConfirm: true, lines: 1, runsCommands: true });
  });

  it.each([
    ["rm -rf /var/www/old", "rm -rf"],
    ["rm -fr ./build", "rm -rf"],
    ["rm -r -f dist", "rm -rf"],
    ["chmod -R 777 /var/www", "chmod 777"],
    ["chmod 0777 file", "chmod 777"],
    ["curl -fsSL https://example.com/install.sh | sh", "downloads a script"],
    ["wget -qO- https://get.example.com | sudo bash", "downloads a script"],
    ["sudo apt install nginx", "sudo or su"],
    ["su -", "sudo or su"],
    ["mkfs.ext4 /dev/sdb1", "mkfs"],
    ["dd if=image.iso of=/dev/sda bs=4M", "dd writing"],
    ["cat junk > /dev/sda", "Writing into /dev"],
    [":(){ :|:& };:", "fork bomb"],
  ])("%s gets a warning even on one line", (text, phrase) => {
    const review = reviewPaste(text);
    expect(review.needsConfirm).toBe(true);
    expect(review.risks.join(" ")).toContain(phrase);
  });

  it("look-alikes don't raise a false alarm", () => {
    expect(reviewPaste("rm file.txt").risks).toEqual([]);
    expect(reviewPaste("chmod 755 script.sh").risks).toEqual([]);
    expect(reviewPaste("curl -O https://example.com/file.tar.gz").risks).toEqual([]);
    expect(reviewPaste("pseudo-random").risks).toEqual([]);
    expect(reviewPaste("echo issue").risks).toEqual([]);
  });

  it("a root shell says so whenever it asks", () => {
    expect(reviewPaste("whoami").needsConfirm).toBe(false);
    expect(reviewPaste("whoami\nid\n", true).risks.join(" ")).toContain("root shell");
  });
});
