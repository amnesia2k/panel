import { Upload } from "lucide-react";
import { type DragEvent, useEffect, useId, useState } from "react";
import { Command, Note } from "@/components/help/help-guide";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { checkPublicKey, keyFingerprint, keyTypeLabel, MAX_KEY_FILE_BYTES, type PublicKey } from "../ssh-key";
import { fingerprintCommand, type Computer } from "../ssh-commands";

/** The key the person picked, with the fingerprint the browser worked out. */
export interface PickedKey {
  key: PublicKey;
  fingerprint: string;
}

interface KeyUploadProps {
  computer: Computer;
  fileName: string;
  onPicked: (picked: PickedKey | undefined) => void;
}

/** How to reach the hidden .ssh folder in each system's file picker. */
const HIDDEN_FOLDER_TIP: Record<Computer, string> = {
  windows: "In the file box, type %USERPROFILE%\\.ssh and press Enter.",
  mac: "Press Cmd+Shift+G and type ~/.ssh (Cmd+Shift+. shows hidden files).",
  linux: "Press Ctrl+H to show hidden folders, then open .ssh.",
};

/**
 * Screen 5: the public key by file picker, drag and drop, or paste. The
 * browser reads the file itself and nothing is sent from here: installing
 * is the next step, with its own preview.
 */
export function KeyUpload({ computer, fileName, onPicked }: KeyUploadProps) {
  const inputId = useId();
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string>();
  const [choices, setChoices] = useState<PublicKey[]>([]);
  const [picked, setPicked] = useState<PickedKey>();
  const [dragging, setDragging] = useState(false);

  useEffect(() => onPicked(picked), [picked, onPicked]);

  const choose = async (key: PublicKey) => {
    setChoices([]);
    setProblem(undefined);
    setPicked({ key, fingerprint: await keyFingerprint(key) });
  };

  const check = async (content: string) => {
    setPicked(undefined);
    setChoices([]);
    setProblem(undefined);
    const result = checkPublicKey(content);
    switch (result.kind) {
      case "ok":
        await choose(result.key);
        return;
      case "several":
        setChoices(result.keys);
        return;
      case "private":
        setProblem("This is the private key: it must never leave your computer, and nothing was sent. Pick the file with the same name ending in .pub.");
        return;
      case "ppk":
        setProblem(
          "This is a PuTTY key file (.ppk), and nothing was sent. In PuTTYgen, load it and copy the box \"Public key for pasting into OpenSSH authorized_keys file\", or run puttygen key.ppk -O public-openssh, then paste that here.",
        );
        return;
      case "invalid":
        setProblem(result.reason);
    }
  };

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_KEY_FILE_BYTES) {
      setProblem("That file is too big to be a public key (they are under 16 KiB). Pick the .pub file.");
      return;
    }
    const content = await file.text();
    setText("");
    await check(content);
  };

  const drop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    void readFile(event.dataTransfer.files[0]);
  };

  return (
    <div className="flex flex-col gap-4">
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
        className={`flex flex-col items-start gap-2 rounded-lg border border-dashed p-4 ${dragging ? "border-signal-strong bg-signal-soft" : "border-border"}`}
      >
        <label htmlFor={inputId} className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium">
          <Upload aria-hidden className="h-4 w-4" />
          Choose your .pub file, or drop it here
        </label>
        <input
          id={inputId}
          type="file"
          accept=".pub"
          className="text-sm"
          onChange={(event) => {
            void readFile(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <Note>{HIDDEN_FOLDER_TIP[computer]} The file is read here in your browser; nothing is uploaded until you install it.</Note>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${inputId}-paste`} className="text-sm font-medium">
          Or paste it
        </label>
        <textarea
          id={`${inputId}-paste`}
          rows={3}
          spellCheck={false}
          autoCapitalize="none"
          autoComplete="off"
          placeholder="ssh-ed25519 AAAA… you@laptop"
          value={text}
          onChange={(event) => setText(event.target.value)}
          className="rounded-md border border-input bg-surface px-3 py-2 font-mono text-xs break-all"
        />
        <div>
          <Button size="sm" variant="outline" disabled={text.trim() === ""} onClick={() => void check(text)}>
            Check this key
          </Button>
        </div>
      </div>

      {problem ? <InlineError>{problem}</InlineError> : null}

      {choices.length > 0 ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">This file holds {choices.length} keys. Which one is this computer's?</legend>
          {choices.map((key) => (
            <Button key={key.body} size="sm" variant="outline" className="justify-start font-mono" onClick={() => void choose(key)}>
              {key.type} …{key.body.slice(-12)} {key.comment}
            </Button>
          ))}
        </fieldset>
      ) : null}

      {picked ? (
        <section aria-label="Is this the right key?" className="flex flex-col gap-2 rounded-md bg-muted px-3 py-3 text-sm">
          <p className="font-medium">Is this the right key?</p>
          {picked.key.converted ? <Note>It was in the SSH2 format some Windows tools write, so it was turned into the one-line form:</Note> : null}
          <code className="font-mono text-xs break-all">{picked.key.line}</code>
          <p>
            <span className="font-mono">{picked.fingerprint}</span> {picked.key.comment || "(no label)"} ({keyTypeLabel(picked.key.type)})
          </p>
          <Command label="Compare with what your computer prints for it:" text={fingerprintCommand(computer, fileName)} />
        </section>
      ) : null}
    </div>
  );
}
