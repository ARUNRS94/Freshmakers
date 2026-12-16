import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { one, q } from './db.js';
import { bad, notFound } from './http.js';

/** The document a photo belongs to */
export type PhotoParent = 'site_receipt_id' | 'grn_id' | 'dispatch_id' | 'lp_id';

// Vercel refuses request bodies over 4.5 MB, so the whole set has to stay under that once base64 encoded
export const MAX_PHOTOS = 4;
const MAX_BYTES = 800 * 1024;

/** Saves the photos sent with a GRN (base64 JPEGs, already shrunk by the app) in the GRN's own transaction */
export async function savePhotos(c: PoolClient, parent: PhotoParent, parentId: number, photos: unknown, userId: number) {
  if (photos === undefined || photos === null) return;
  if (!Array.isArray(photos)) throw bad('Photos must be a list');
  if (photos.length > MAX_PHOTOS) throw bad(`Add up to ${MAX_PHOTOS} photos`);
  for (const p of photos) {
    const data = Buffer.from(typeof p === 'string' ? p.replace(/^data:image\/jpeg;base64,/, '') : '', 'base64');
    if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff) throw bad('A photo could not be read. Remove it and add it again.');
    if (data.length > MAX_BYTES) throw bad('A photo is too large');
    const row = await one<{ id: number }>(`INSERT INTO grn_photos(${parent}, size_bytes, created_by) VALUES ($1,$2,$3) RETURNING id`, [parentId, data.length, userId], c);
    await c.query('INSERT INTO grn_photo_data(photo_id, data) VALUES ($1,$2)', [row!.id, data]);
  }
}

export async function photoIds(parent: PhotoParent, parentId: number) {
  return (await q<{ id: number }>(`SELECT id FROM grn_photos WHERE ${parent}=$1 ORDER BY id`, [parentId])).map((x) => x.id);
}

/** Sends one photo; the caller has already checked access to the document it belongs to */
export async function sendPhoto(res: Response, parent: PhotoParent, parentId: number, photoId: string) {
  const row = await one<{ data: Buffer }>(`SELECT d.data FROM grn_photos p JOIN grn_photo_data d ON d.photo_id=p.id WHERE p.id=$1 AND p.${parent}=$2`, [photoId, parentId]);
  if (!row) throw notFound('Photo');
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' }).send(row.data);
}
