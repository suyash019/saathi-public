// Loopback demo only. Each recording or spoken response is removed as soon as it is processed.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
const run = promisify(execFile);
const model = join(homedir(), "Library/Caches/Saathi/ggml-base.en.bin");

async function temporaryAudio(processFile) {
  const dir = await mkdtemp(join(tmpdir(), "saathi-speech-"));
  try {
    return await processFile(join(dir, "speech.wav"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function localSpeech() {
  const whisper = ["/opt/homebrew/bin/whisper-cli", "/usr/local/bin/whisper-cli"].find((p) => existsSync(p));
  if (!whisper || !existsSync(model)) return {};
  return {
    speechStatus: { provider: "local", server_transcription: true, server_synthesis: true, note: "Speech is processed on this Mac." },
    localTranscribe: (audio) =>
      temporaryAudio(async (path) => {
        await writeFile(path, audio);
        const { stdout } = await run(whisper, ["-m", model, "-f", path, "-l", "en", "-nt", "-np"], { timeout: 25000, maxBuffer: 64000 });
        return { text: stdout.trim() };
      }),
    localSpeak: (text) =>
      temporaryAudio(async (path) => {
        const proc = run("/usr/bin/say", ["-f", "-", "-o", path, "--file-format=WAVE", "--data-format=LEI16@22050"], { timeout: 20000 });
        proc.child.stdin.on("error", () => {});
        proc.child.stdin.end(text);
        await proc;
        return readFile(path);
      }),
  };
}
