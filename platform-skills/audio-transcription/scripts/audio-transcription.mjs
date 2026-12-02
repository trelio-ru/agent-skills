#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {artifacts, childEnvironment, ensureSetup, gigaamV4, installationPlan, modelDirectory, nemotron, performSetup, providerRoot, pythonPath, ready, startSetup, whisper} from './bootstrap.mjs';
import {atomicJson, privateDirectory, readJson, stateDirectory} from './storage.mjs';

// The catalog has its own patch history. This executable implements the
// source-original protocol admitted by the common host/backend from 1.2.0;
// aligning it down to the catalog version would disable genuine voice reads.
export const RUNTIME_VERSION = '1.6.2';
const busy = new Set(['queued', 'validating', 'loading', 'transcribing', 'diarizing']);
// The suffix admits a local file to the worker. FFmpeg detects its container
// from the bytes because some recorders save CAF audio with an .m4a suffix.
const supported = new Set(['.wav', '.mp3', '.m4a', '.aac', '.caf', '.flac', '.ogg', '.opus', '.aif', '.aiff', '.mp4', '.mov', '.mkv', '.webm']);
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');

export function argumentsObject(argv) {
  const result = {command: argv[0] || 'doctor'};
  const allowed = {ensure: ['model'], setup: ['approve', 'model'], start: ['input', 'output-dir', 'model', 'language', 'diarization'],
    status: ['job-dir'], resume: ['job-dir'], cancel: ['job-dir'], doctor: ['model'], guides: []};
  if (!Object.hasOwn(allowed, result.command)) throw Error('AUDIO_COMMAND_INVALID');
  for (let i = 1; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/u, '');
    if (!argv[i]?.startsWith('--') || !allowed[result.command].includes(key) || !argv[i + 1] || Object.hasOwn(result, key)) throw Error('AUDIO_ARGUMENTS_INVALID');
    result[key] = argv[i + 1];
  }
  return result;
}

function startSelection({model, language}) {
  // Keep the legacy, no-options caller on GigaAM. The agent can pass a
  // known/likely language or request detection without guessing a locale.
  if (language !== undefined && !/^(?:auto|[a-z]{2,3})$/u.test(language)) throw Error('AUDIO_LANGUAGE_INVALID');
  const selected = model ?? (language === undefined || language === 'ru' ? gigaamV4.model : whisper.model);
  if (selected === artifacts.model) throw Error('AUDIO_MODEL_RESUME_ONLY');
  if (selected === nemotron.model) throw Error('AUDIO_DIARIZATION_REQUIRES_ASR');
  if (selected === gigaamV4.model && language !== undefined && language !== 'ru') throw Error('AUDIO_LANGUAGE_MODEL_MISMATCH');
  return {model: selected, language: language ?? (selected === whisper.model ? 'auto' : 'ru')};
}

function jobModel(state) {
  // A legacy job stays readable through status. Resume can only append
  // with the decoder that produced the saved segments.
  if (state.model === artifacts.model
    || state.model === gigaamV4.model && state.modelRevision === gigaamV4.revision && state.language === 'ru'
    || state.model === whisper.model && state.modelRevision === whisper.revision) return state.model;
  throw Error('AUDIO_JOB_MODEL_MISMATCH');
}

function jobDiarization(state, root) {
  if (state.diarization === undefined) return null;
  if (state.model === artifacts.model || state.diarization?.model !== nemotron.model
    || state.diarization?.revision !== nemotron.revision || state.diarization?.runtimeVersion !== nemotron.runtimeVersion) {
    throw Error('AUDIO_DIARIZATION_JOB_MISMATCH');
  }
  return modelDirectory(root, nemotron.model);
}

function prepareForJob(directory, model, argv) {
  return {...ensureSetup(directory, {model}), preparingModel: model, consentRequired: false, nextCommand: argv};
}

function prepareNewDiarization(root, selection, argv) {
  if (selection === 'off') return {};
  const directory = modelDirectory(root, nemotron.model);
  try {
    if (ready(directory, nemotron.model)) return {diarizationRoot: directory};
    const preparation = prepareForJob(directory, nemotron.model, argv);
    if (preparation.state === 'ready') return {diarizationRoot: directory};
    // Default diarization is an enhancement to the requested transcript. A
    // confirmed setup failure leaves the ASR usable. Explicit Nemotron use,
    // an active installer and an ambiguous start retain their own outcomes.
    if (selection === undefined && preparation.ok === false && preparation.state === 'failed') {
      return {diarizationSkipped: preparation.errorCode};
    }
    return {preparation};
  } catch (error) {
    if (selection === undefined && error.message === 'AUDIO_DIARIZATION_PLATFORM_UNSUPPORTED') {
      return {diarizationSkipped: error.message};
    }
    throw error;
  }
}

function jobDirectory(options) {
  const value = options['job-dir'];
  if (!value || !path.isAbsolute(value) || !fs.existsSync(value)) throw Error('AUDIO_JOB_REQUIRED');
  return privateDirectory(value);
}

function launchWorker(directory, stateRoot, {resume = false, diarizationRoot = null} = {}) {
  const state = readJson(path.join(directory, 'job.json'));
  if (!state || state.schemaVersion !== 1) throw Error('AUDIO_JOB_INVALID');
  // Keep model identity separate from the job schema: a valid pre-upgrade job
  // is still readable through status, but cannot receive a different decoder's
  // words. Refuse before writing launch/cancellation receipts or spawning.
  const model = jobModel(state);
  if (state.state === 'completed') return projection(directory, state);
  const launched = readJson(path.join(directory, 'launch.json'));
  if (resume && (launchAlive(launched) || busy.has(state.state) && processAlive(state.pid))) return projection(directory, state);
  const runId = resume ? randomUUID() : state.runId;
  // Publish the run identity before spawning. A cancellation issued while the
  // interpreter starts must address the new run, including an explicit resume.
  // This receipt is separate from job.json, which belongs to the OS-locked
  // Python worker; Node must never overwrite a concurrently saved segment.
  const receipt = {runId, startedAt: Date.now(), pid: null};
  atomicJson(path.join(directory, 'launch.json'), receipt);
  // A Python OS file lock arbitrates concurrent resume calls; Node never kills
  // a PID read from a job file, so recycled PIDs cannot become a kill target.
  const worker = spawn(pythonPath(stateRoot), ['-I', path.join(providerRoot, 'engine', 'worker.py'),
    '--job-dir', directory, '--state-dir', stateRoot, '--run-id', runId,
    '--model', model, ...(diarizationRoot ? ['--diarization-root', diarizationRoot] : []), ...(resume ? ['--resume'] : [])],
    {shell: false, windowsHide: true, detached: true, stdio: 'ignore', env: childEnvironment(stateRoot)});
  worker.on('error', () => {
    const current = readJson(path.join(directory, 'launch.json'));
    if (current?.runId === runId) atomicJson(path.join(directory, 'launch.json'), {...current, failed: true});
  });
  atomicJson(path.join(directory, 'launch.json'), {...receipt, pid: worker.pid ?? null});
  worker.unref();
  return {ok: true, state: 'queued', jobDirectory: directory, nextCommand: ['status', '--job-dir', directory]};
}

function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try {process.kill(pid, 0); return true;} catch {return false;}
}

function launchAlive(receipt) {
  return receipt && !receipt.failed && (processAlive(receipt.pid) || receipt.pid === null && Date.now() - receipt.startedAt < 10000);
}

function projection(directory, state) {
  const launched = readJson(path.join(directory, 'launch.json'));
  let observed = state.state;
  let errorCode = state.errorCode || null;
  if (state.state !== 'completed' && launched && launched.runId !== state.runId && launchAlive(launched)) observed = 'queued';
  else if (busy.has(state.state) && !processAlive(state.pid) && !launchAlive(launched)) {
    // The worker can publish its final snapshot and exit between our initial
    // read and the PID probe. Check the same job/run once more before inferring
    // an interruption. Only a terminal snapshot makes final files visible.
    const latest = readJson(path.join(directory, 'job.json'));
    if (latest && latest.id === state.id && latest.runId === state.runId
      && ['completed', 'cancelled', 'failed'].includes(latest.state)) {
      state = latest;
      observed = state.state;
      errorCode = state.errorCode || null;
    } else {
      observed = 'interrupted';
      errorCode = launched?.failed ? 'AUDIO_WORKER_START_FAILED' : 'AUDIO_WORKER_INTERRUPTED';
    }
  }
  const answer = {ok: true, model: state.model, state: observed, completedSegments: state.segments?.length || 0,
    processedSeconds: state.processedSamples / 16000 || 0, totalSeconds: state.totalSeconds ?? null,
    errorCode, jobDirectory: directory};
  if (state.language !== undefined) answer.language = state.language;
  if (state.state === 'completed' || state.diarization && state.transcriptionComplete === true) {
    answer.files = ['transcript.txt', 'transcript.srt', 'transcript.json'].map(name => path.join(directory, name));
    // The media job cannot infer or authorize a meeting write. Remind the agent
    // to carry the original request through completion, including after resume.
    answer.completionGuidance = 'If the user identified this recording as a meeting or call in operational Trelio work, continue the meeting workflow with the complete transcript.txt before replying. Honor transcription-only, analysis-only, read-only and do-not-save requests. Report a specific blocker if capture cannot finish.';
  }
  if (state.diarization) {
    const {model, revision, runtimeVersion} = state.diarization;
    answer.diarization = {model, revision, runtimeVersion, state: answer.state};
    if (answer.state === 'completed') {
      answer.diarization.files = ['transcript.speakers.txt', 'transcript.speakers.json'].map(name => path.join(directory, name));
    }
  } else if (typeof state.diarizationSkipped === 'string' && /^AUDIO_[A-Z_]+$/u.test(state.diarizationSkipped)) {
    answer.diarization = {model: nemotron.model, state: 'unavailable', errorCode: state.diarizationSkipped};
  }
  return answer;
}

export async function run(argv, {root = stateDirectory()} = {}) {
  const options = argumentsObject(argv);
  if (options.command === 'guides') {
    // The host reads the signed pages directly. The diagnostic CLI lists the
    // same package members in the same order, before setup or model I/O.
    const declaration = path.join(providerRoot, 'trelio-instruction-guides.json');
    const {files} = JSON.parse(fs.readFileSync(declaration, 'utf8'));
    const {fileDigest} = await import('./bootstrap.mjs');
    const guides = await Promise.all(files.map(async relative => {
      const file = path.join(providerRoot, relative);
      return {path: file, bytes: fs.statSync(file).size, sha256: await fileDigest(file)};
    }));
    return {ok: true, guides};
  }
  if (['doctor', 'ensure', 'setup'].includes(options.command)) {
    const model = options.model ?? gigaamV4.model;
    const directory = modelDirectory(root, model);
    const plan = installationPlan(directory, model);
    if (options.command === 'doctor') {
      const installed = ready(directory, model);
      return {ok: true, ready: installed, model, runtimeVersion: RUNTIME_VERSION,
        setup: readJson(path.join(directory, 'setup.json')),
        ...(!installed ? {downloadPlan: plan, consentRequired: false, automaticSetupAvailable: true} : {})};
    }
    if (options.command === 'ensure') return ensureSetup(directory, {model});
    if (!options.approve) return {ok: true, consentRequired: false, downloadPlan: plan,
      nextCommand: ['ensure', ...(options.model ? ['--model', model] : [])]};
    return startSetup(options.approve, directory, {model});
  }
  if (options.command === 'status') {
    const directory = jobDirectory(options);
    const state = readJson(path.join(directory, 'job.json'));
    if (!state) throw Error('AUDIO_JOB_INVALID');
    return projection(directory, state);
  }
  if (options.command === 'cancel') {
    const directory = jobDirectory(options);
    const state = readJson(path.join(directory, 'job.json'));
    if (!state) throw Error('AUDIO_JOB_INVALID');
    const launched = readJson(path.join(directory, 'launch.json'));
    const active = state.state !== 'completed' && (busy.has(state.state) || launchAlive(launched));
    if (active) atomicJson(path.join(directory, 'cancel.json'), {runId: launchAlive(launched) ? launched.runId : state.runId});
    return {ok: true, state: active ? 'cancellation-requested' : state.state, jobDirectory: directory};
  }
  if (options.command === 'resume') {
    const directory = jobDirectory(options), state = readJson(path.join(directory, 'job.json'));
    if (!state || state.schemaVersion !== 1) throw Error('AUDIO_JOB_INVALID');
    const model = jobModel(state);
    if (state.state === 'completed') return projection(directory, state);
    const stateRoot = modelDirectory(root, model);
    const diarizationRoot = jobDiarization(state, root);
    if (!ready(stateRoot, model)) return prepareForJob(stateRoot, model, argv);
    if (diarizationRoot && !ready(diarizationRoot, nemotron.model)) {
      return prepareForJob(diarizationRoot, nemotron.model, argv);
    }
    if (diarizationRoot) privateDirectory(path.join(diarizationRoot, 'models'));
    return launchWorker(directory, stateRoot, {resume: true, diarizationRoot});
  }
  const {model, language} = startSelection(options);
  const stateRoot = modelDirectory(root, model);
  if (![undefined, 'off', nemotron.model].includes(options.diarization)) throw Error('AUDIO_DIARIZATION_INVALID');
  const input = options.input, output = options['output-dir'];
  if (!input || !output || !path.isAbsolute(input) || !path.isAbsolute(output) || !supported.has(path.extname(input).toLowerCase())) throw Error('AUDIO_INPUT_OR_OUTPUT_INVALID');
  const stat = fs.lstatSync(input, {throwIfNoEntry: false});
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.size === 0) throw Error('AUDIO_INPUT_OR_OUTPUT_INVALID');
  const directory = privateDirectory(output);
  if (fs.readdirSync(directory).length) throw Error('AUDIO_OUTPUT_NOT_EMPTY');
  // Validate the requested local job before starting a download. Preparation
  // creates no inference claim; after ready the SAME command can create its
  // one job in this still-empty directory, without another owner dialogue.
  if (!ready(stateRoot, model)) return prepareForJob(stateRoot, model, argv);
  const {diarizationRoot, diarizationSkipped, preparation} = prepareNewDiarization(root, options.diarization, argv);
  if (preparation) return preparation;
  if (diarizationRoot) privateDirectory(path.join(diarizationRoot, 'models'));
  atomicJson(path.join(directory, 'job.json'), {schemaVersion: 1, id: randomUUID(), model,
    modelRevision: model === whisper.model ? whisper.revision : gigaamV4.revision, language,
    ...(diarizationRoot ? {diarization: {model: nemotron.model, revision: nemotron.revision, runtimeVersion: nemotron.runtimeVersion}} : {}),
    ...(diarizationSkipped ? {diarizationSkipped} : {}),
    state: 'queued', runId: randomUUID(), input: path.resolve(input), originalSize: stat.size, originalMtimeMs: stat.mtimeMs,
    segments: [], processedSamples: 0, createdAt: new Date().toISOString()});
  return launchWorker(directory, stateRoot, {diarizationRoot});
}

// Match the same physical entrypoint under a linked cache directory without
// starting CLI or private source dispatch when this module is only imported.
const isDirectInvocation = () => {
  if (!process.argv[1]) return false;
  try {
    return path.relative(fs.realpathSync.native(fileURLToPath(import.meta.url)),
      fs.realpathSync.native(process.argv[1])) === '';
  } catch { return false; }
};
if (isDirectInvocation()) {
  try {
    if (process.argv[2] === '__setup' && process.env.TRELIO_AUDIO_SETUP_ROOT) {
      await performSetup(process.argv[3], process.env.TRELIO_AUDIO_SETUP_ROOT, {model: process.argv[4]});
    } else if(process.argv[2]==='source-original'||process.env.TRELIO_ASSISTANT_SOURCE_AUDIO!==undefined){
      // A dedicated native source profile, not an ordinary CLI/setup alias.
      // All paths/original bytes stay in the SAME bounded private pipe/job.
      if(process.env.TRELIO_ASSISTANT_SOURCE_AUDIO!=='1'||process.argv.length!==3||process.argv[2]!=='source-original')
        throw Error('AUDIO_SOURCE_INPUT_INVALID');
      const {readSourceOriginalInput,processSourceOriginal}=await import('./source-original.mjs');
      emit(await processSourceOriginal(await readSourceOriginalInput(process.stdin),{root:stateDirectory(),run}));
    } else emit(await run(process.argv.slice(2)));
  } catch (error) {
    emit({ok: false, errorCode: /^AUDIO_[A-Z_]+$/u.test(error.message) ? error.message : 'AUDIO_OPERATION_FAILED'});
    process.exitCode = 1;
  }
}
