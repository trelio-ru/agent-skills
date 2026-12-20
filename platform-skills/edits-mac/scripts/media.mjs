import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, Fault, record } from './mcp.mjs';

// Use system tools with fixed script names. A missing developer installation
// must not bring a system installation dialog to the front.
function run(binary, args, data = '', timeout = 60000) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { shell: false, timeout, stdio:['pipe','pipe','ignore'] });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', s => { output += s; });
    child.on('error', reject);
    child.stdin.on('error', () => {}); // Early exit is handled by close.
    child.on('close', code => code === 0 ? resolve(output.trim()) : reject(new Fault(
      code === 3 ? 'time_outside_source' : 'native_operation_failed')));
    child.stdin.end(data);
  });
}
const script = name => fileURLToPath(new URL(name, import.meta.url));

export async function enableQuietly() {
  try {
    return await run('/usr/bin/osascript', ['-l','JavaScript',script('automation.js')], '', 6000);
  } catch { return 'manual_enable'; }
}

const previewDir = () => mkdtemp(join(tmpdir(), 'fippo-edits-'));
export async function inspect({path, times}, frames) {
  check(typeof path === 'string' && isAbsolute(path) && (await stat(path).catch(() => null))?.isFile(), 'local_video_required');
  if (frames) check(Array.isArray(times) && times.length && times.every(Number.isFinite), 'timestamps_required');
  try {
    await run('/usr/bin/xcode-select', ['-p']);
    await run('/usr/bin/xcrun', ['--find','swift']);
  } catch { throw new Fault('swift_unavailable'); }
  const directory = frames ? await previewDir() : undefined;
  try {
    return JSON.parse(await run('/usr/bin/xcrun', ['swift','-suppress-warnings',script('media.swift')],
      JSON.stringify({path, times: frames ? times : [], directory})));
  } catch (err) {
    if (directory) await rm(directory, {recursive:true, force:true});
    throw err;
  }
}

// Use integer microseconds while laying out the sequence. Keep the original
// in/out points with every placement, so changing an intro cannot silently
// re-trim a later line of dialogue. A mismatch is reported, never auto-cut.
export function plan({clips, targetSeconds}) {
  const valid = n => Number.isFinite(n) && n >= 0;
  check(Array.isArray(clips) && clips.length && (targetSeconds === undefined || valid(targetSeconds)), 'invalid_plan');
  let end = 0;
  const timeline = clips.map((clip, index) => {
    check(record(clip) && typeof clip.source === 'string' && clip.source.trim() &&
      valid(clip.start) && valid(clip.end) && clip.end > clip.start, 'invalid_clip');
    const start = end;
    end += Math.round((clip.end - clip.start) * 1e6);
    check(clip.speech === undefined || Array.isArray(clip.speech), 'invalid_speech');
    const cuts = (clip.speech ?? []).filter(range => {
      check(Array.isArray(range) && range.length === 2 && range.every(valid) && range[1] > range[0], 'invalid_speech');
      return [clip.start, clip.end].some(t => range[0] < t && t < range[1]);
    });
    return {index, source:clip.source, in:clip.start, out:clip.end,
      timelineStart:start/1e6, timelineEnd:end/1e6, speechCuts:cuts};
  });
  return {timeline, durationSeconds:end/1e6,
    ...(targetSeconds === undefined ? {} : {overSeconds:(end - Math.round(targetSeconds * 1e6))/1e6})};
}

// Never send inline image blobs or oversized timeline descriptions down the
// model pipe. Only this invocation creates files, all in a new private folder.
export async function projectResult(result, token) {
  let dir;
  const save = async (name, bytes) => {
    dir ??= await previewDir();
    const file = join(dir, name);
    await writeFile(file, bytes, {flag:'wx', mode:0o600});
    return file;
  };
  try {
    // The server may echo authentication material in diagnostics. Filter
    // both text content and structured values before writing a file or JSON.
    const clean = JSON.parse(JSON.stringify(result).replaceAll(token, '[redacted]'));
    for (const [index, item] of (Array.isArray(clean.content) ? clean.content : []).entries()) {
      if (item.type !== 'image' || typeof item.data !== 'string') continue;
      const ext = new Map([['image/png','png'],['image/jpeg','jpg'],['image/webp','webp']]).get(item.mimeType);
      clean.content[index] = ext
        ? {type:'local_image', path:await save('preview-' + index + '.' + ext, Buffer.from(item.data,'base64'))}
        : {type:'unsupported_image'};
    }
    const text = JSON.stringify(clean);
    if (Buffer.byteLength(text) <= 18000) return clean;
    return { resultFile:await save('response.json', text), isError:clean.isError === true };
  } catch {
    if (dir) await rm(dir, {recursive:true,force:true}).catch(() => {});
    throw new Fault('result_unavailable');
  }
}
