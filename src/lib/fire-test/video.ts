// The how-to video from Keystatic: any YouTube link people are likely to paste
// (Shorts, watch, youtu.be, embed) becomes a privacy-friendly embed; a file
// under /public plays in a <video>. Anything else shows nothing.

export type Video =
  | { kind: 'embed'; src: string; portrait: boolean }
  | { kind: 'file'; src: string; portrait: boolean };

const YT_ID = /^[\w-]{11}$/;

export function videoFor(raw: string): Video | null {
  const url = raw.trim();
  if (/^\/[\w\-./]+\.(mp4|webm)$/.test(url) && !url.includes('..')) {
    return { kind: 'file', src: url, portrait: false };
  }
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.replace(/^(www\.|m\.)/, '');
  let id = '';
  let portrait = false;
  if (host === 'youtu.be') {
    id = u.pathname.slice(1);
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const [, first, second] = u.pathname.split('/');
    if (first === 'watch') id = u.searchParams.get('v') ?? '';
    else if (first === 'shorts') { id = second ?? ''; portrait = true; }
    else if (first === 'embed') id = second ?? '';
  }
  if (!YT_ID.test(id)) return null;
  return { kind: 'embed', src: `https://www.youtube-nocookie.com/embed/${id}?rel=0`, portrait };
}
