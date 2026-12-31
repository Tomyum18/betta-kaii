'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PRODUCT_MAX_SECONDS = 10;
const CHAT_MAX_HEIGHT = 720;
const CHAT_MAX_WIDTH = 1280;

function ffmpegPath() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  try {
    const bundled = require('ffmpeg-static');
    if (bundled && fs.existsSync(bundled)) return bundled;
  } catch (e) {}
  return 'ffmpeg';
}

function ffprobePath() {
  const ffmpeg = ffmpegPath();
  if (ffmpeg !== 'ffmpeg') {
    const probe = path.join(path.dirname(ffmpeg), 'ffprobe');
    if (fs.existsSync(probe)) return probe;
  }
  if (process.env.FFPROBE_PATH && fs.existsSync(process.env.FFPROBE_PATH)) {
    return process.env.FFPROBE_PATH;
  }
  return 'ffprobe';
}

function run(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(bin + ' timed out'));
    }, timeoutMs || 180000);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve({ stdout, stderr });
      const err = new Error((stderr || stdout || (bin + ' failed')).trim().split('\n').slice(-8).join('\n'));
      err.code = code;
      err.stderr = stderr;
      err.stdout = stdout;
      reject(err);
    });
  });
}

function parseFfmpegInfo(stderr) {
  const streams = [];
  const format = {};
  const duration = String(stderr || '').match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (duration) {
    format.duration = String((Number(duration[1]) * 3600) + (Number(duration[2]) * 60) + Number(duration[3]));
  }
  String(stderr || '').split(/\n/).forEach((line) => {
    const video = line.match(/Stream #.*Video:\s*([A-Za-z0-9_]+)[^,]*,\s*([A-Za-z0-9_]+).*?(\d{2,5})x(\d{2,5})/);
    if (video) {
      streams.push({
        codec_type: 'video',
        codec_name: video[1],
        pix_fmt: video[2],
        width: Number(video[3]),
        height: Number(video[4])
      });
      return;
    }
    const audio = line.match(/Stream #.*Audio:\s*([A-Za-z0-9_]+)/);
    if (audio) streams.push({ codec_type: 'audio', codec_name: audio[1] });
  });
  return { format, streams };
}

async function probe(file) {
  try {
    const { stdout } = await run(ffprobePath(), [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      file
    ], 30000);
    const parsed = JSON.parse(stdout || '{}');
    if (parsed && Array.isArray(parsed.streams) && parsed.streams.length) return parsed;
  } catch (e) {}
  try {
    const result = await run(ffmpegPath(), ['-hide_banner', '-i', file], 30000);
    return parseFfmpegInfo(result.stderr);
  } catch (e) {
    return parseFfmpegInfo((e && (e.stderr || e.message)) || '');
  }
}

function videoStream(info) {
  return (info.streams || []).find((s) => s.codec_type === 'video') || null;
}

function audioStream(info) {
  return (info.streams || []).find((s) => s.codec_type === 'audio') || null;
}

function even(n) {
  const v = Math.max(2, Math.round(Number(n) || 2));
  return v % 2 === 0 ? v : v - 1;
}

function scaleFilter(maxW, maxH) {
  return "scale='min(" + maxW + ",iw)':'min(" + maxH + ",ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2";
}

async function transcodeChatVideo(inputPath, outputPath) {
  const info = await probe(inputPath);
  const hasAudio = !!audioStream(info);
  const args = [
    '-y',
    '-i', inputPath,
    '-map', '0:v:0',
    '-vf', scaleFilter(CHAT_MAX_WIDTH, CHAT_MAX_HEIGHT),
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '26',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart'
  ];
  if (hasAudio) {
    args.push('-map', '0:a:0', '-c:a', 'aac', '-b:a', '96k', '-ac', '2');
  } else {
    args.push('-an');
  }
  args.push(outputPath);
  await run(ffmpegPath(), args, 240000);
  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size < 32) {
    throw new Error('The compressed video was empty.');
  }
  return probe(outputPath);
}

async function compressProductClip(inputPath, outputPath, options) {
  const opts = options || {};
  const start = Math.max(0, Number(opts.trimStart) || 0);
  const info = await probe(inputPath);
  const duration = Number((info.format && info.format.duration) || 0);
  const remain = duration > 0 ? Math.max(0.5, duration - start) : PRODUCT_MAX_SECONDS;
  const clip = Math.min(PRODUCT_MAX_SECONDS, remain);
  const args = ['-y'];
  if (start > 0) args.push('-ss', String(start));
  args.push(
    '-i', inputPath,
    '-t', String(clip),
    '-an',
    '-vf', scaleFilter(CHAT_MAX_WIDTH, CHAT_MAX_HEIGHT),
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '28',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    outputPath
  );
  await run(ffmpegPath(), args, 180000);
  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size < 32) {
    throw new Error('The product clip was empty.');
  }
  return probe(outputPath);
}

async function compressProductPhoto(inputPath, outputPath, options) {
  const opts = options || {};
  const maxPx = Math.max(320, Number(opts.maxPx) || 1600);
  const ext = String(outputPath || '').toLowerCase();
  const args = [
    '-y',
    '-i', inputPath,
    '-vf', "scale='min(" + maxPx + ",iw)':'min(" + maxPx + ",ih)':force_original_aspect_ratio=decrease",
    '-frames:v', '1'
  ];
  if (ext.endsWith('.webp')) {
    args.push('-c:v', 'libwebp', '-quality', '80');
  } else {
    args.push('-q:v', '3');
  }
  args.push(outputPath);
  await run(ffmpegPath(), args, 60000);
  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size < 32) {
    throw new Error('The product photo was empty.');
  }
}

async function extractPoster(inputPath, outputPath, options) {
  const opts = options || {};
  const start = Math.max(0, Number(opts.trimStart) || 0);
  const args = ['-y'];
  if (start > 0) args.push('-ss', String(start));
  args.push(
    '-i', inputPath,
    '-frames:v', '1',
    '-q:v', '3',
    '-vf', scaleFilter(CHAT_MAX_WIDTH, CHAT_MAX_HEIGHT),
    outputPath
  );
  await run(ffmpegPath(), args, 60000);
  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size < 32) {
    throw new Error('The poster JPEG was empty.');
  }
}

function tempFile(ext) {
  return path.join(os.tmpdir(), 'bk-' + Date.now() + '-' + Math.random().toString(16).slice(2) + (ext || ''));
}

function isPlayableH264(info) {
  const video = videoStream(info);
  if (!video) return false;
  const codec = String(video.codec_name || '').toLowerCase();
  const pix = String(video.pix_fmt || '').toLowerCase();
  const height = Number(video.height || 0);
  return codec === 'h264' && pix === 'yuv420p' && height > 0 && height <= CHAT_MAX_HEIGHT;
}

module.exports = {
  ffmpegPath,
  ffprobePath,
  probe,
  transcodeChatVideo,
  compressProductClip,
  compressProductPhoto,
  extractPoster,
  tempFile,
  isPlayableH264,
  videoStream,
  audioStream,
  even,
  PRODUCT_MAX_SECONDS
};
