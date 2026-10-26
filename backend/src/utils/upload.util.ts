import multer from 'multer';
import os from 'node:os';

export const upload = multer({ storage: multer.memoryStorage() });

/**
 * Sponsored TV videos: written to the temp folder (a 500MB file must not sit in memory),
 * MP4 only, at most Amazon's 500MB. The service deletes the file when it is done.
 */
export const videoUpload = multer({
  storage: multer.diskStorage({ destination: os.tmpdir() }),
  limits: { fileSize: 500 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ok = /\.mp4$/i.test(file.originalname) || file.mimetype === 'video/mp4';
    if (ok) cb(null, true);
    else cb(new Error('Sponsored TV needs an MP4 video.'));
  },
});
