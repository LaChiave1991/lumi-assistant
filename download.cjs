#!/usr/bin/env node

const fs = require('node:fs');
const path = require('node:path');
const { createProgressAggregator } = require('./lib/task-progress.cjs');
const { downloadFile, extractBVID, getVideoInfo, getVideoPlayurl } = require('./lib/bilibili-downloader.cjs');

function selectBest(items) {
  return [...items].sort((a, b) => Number(b.bandwidth || 0) - Number(a.bandwidth || 0))[0] || null;
}

async function main(argv = process.argv.slice(2)) {
  if (argv.length < 2) {
    console.error('Usage: node download.cjs <video_url_or_bvid> <save_directory>');
    return 1;
  }
  const bvid = extractBVID(argv[0]);
  if (!bvid) throw new Error('Invalid Bilibili BV number or URL.');
  const saveDir = path.resolve(argv[1]);
  fs.mkdirSync(saveDir, { recursive: true });
  console.log(`Video: ${bvid}`);

  const videoInfo = await getVideoInfo(bvid);
  const playData = await getVideoPlayurl(bvid, videoInfo.cid);
  const dash = playData.dash || {};
  const audioOnly = argv.includes('--audio-only');
  const video = selectBest(dash.video || []);
  const audio = selectBest(dash.audio || []);
  const videoUrl = video?.baseUrl || video?.base_url;
  const audioUrl = audio?.baseUrl || audio?.base_url;
  if ((!audioOnly && !videoUrl) || !audioUrl) throw new Error('No usable audio/video streams were returned.');

  const aggregate = createProgressAggregator(audioOnly ? ['audio'] : ['video', 'audio']);
  let lastPrinted = -1;
  const progress = part => ({ receivedBytes, expectedBytes }) => {
    if (!expectedBytes) return;
    const partPercent = (receivedBytes / expectedBytes) * 100;
    const percent = aggregate.update(part, partPercent);
    if (percent - lastPrinted < 0.5 && percent < 100) return;
    lastPrinted = percent;
    console.log(`DOWNLOAD_PROGRESS ${percent.toFixed(1)}% part=${part} receivedBytes=${receivedBytes} totalBytes=${expectedBytes}`);
  };

  await Promise.all([
    ...(!audioOnly ? [downloadFile(videoUrl, path.join(saveDir, `${bvid}_video.mp4`), {
      backupUrls: video.backupUrl || video.backup_url || [], onProgress: progress('video') })] : []),
    downloadFile(audioUrl, path.join(saveDir, `${bvid}_audio.mp4`), {
      backupUrls: audio.backupUrl || audio.backup_url || [], onProgress: progress('audio') }),
  ]);
  console.log(`DOWNLOAD_PROGRESS ${aggregate.complete().toFixed(1)}%`);
  console.log(`Downloaded ${audioOnly ? 'audio' : 'video and audio'} to ${saveDir}`);
  return 0;
}

if (require.main === module) {
  main().then(code => {
    if (Number.isInteger(code) && code !== 0) process.exitCode = code;
  }).catch(error => {
    console.error(`Download failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { main };
