/**
 * Titles that still hold a video's name (docs/PLAN-20261206-SONG-VERSIONS.md, step 5): "Artist - Song [version
 * officielle]", "Artist | Song (Official Music Video)", "Artist_Song [OUT NOW] (1)".
 *
 *   - a leading "Artist <separator> " goes when it names the song's artist (or its first artist); the separator may
 *     be "-" (any dash, with spaces: Jay-Z keeps its hyphen), "_" or "|" (operator, Sun 06 Dec 2026: the 162 several-field
 *     mismatches are mostly such downloads);
 *   - bracket groups that say official, video, audio, lyrics, "version officielle", "clip officiel", visualizer, HQ /
 *     HD / 4K, "OUT NOW", and a trailing "(1)", go;
 *   - a group that also says mix, remix, remaster(ed), live, feat, edit or version stays whole (remixes and remasters
 *     use square brackets too).
 *
 * A YouTube download's length often differs from the recording by its intro and outro, so the triage's duration check
 * is looser for it (YOUTUBE_SLACK).
 */

const { nameKey, primaryArtist } = require('./names');

// what a video's name adds, as name keys ("version officielle" and "official version" before "version" is weighed)
const NOISE = ['official music video', 'official video', 'official audio', 'official lyric video', 'official visualizer',
    'official visualiser', 'version officielle', 'clip officiel', 'official version', 'official', 'music video',
    'lyric video', 'lyrics video', 'lyrics', 'lyric', 'video', 'audio', 'visualizer', 'visualiser', 'clip',
    'hq', 'hd', '4k', '1080p', '720p', 'mv', 'out now', 'paroles', 'with lyrics', 'w lyrics'];
const KEEP = ['mix', 'remix', 'remaster', 'remastered', 'live', 'feat', 'ft', 'featuring', 'edit', 'version', 'rmx', 'bootleg'];

// a separator after the artist: a spaced dash of any kind, a pipe, or underscores (spaced or not)
const SEPARATOR = /\s+[-‐-―−]\s+|\s*\|\s*|\s*_+\s*/g;

/** Whether one bracket group's text is the video's (official, lyrics, HQ) and not the song's own version. */
function isNoiseGroup(inner) {
    let k = ` ${nameKey(inner)} `;
    let said = false;
    for (const w of NOISE) {
        if (k.includes(` ${w} `)) { said = true; k = k.split(` ${w} `).join(' '); }
    }
    if (!said) return false;
    return !KEEP.some(w => k.includes(` ${w} `));
}

/** The title without its leading "Artist <separator> " when that artist is one of `artists`. */
function dropArtist(title, artists) {
    const keys = new Set();
    for (const a of artists) {
        if (!a) continue;
        keys.add(nameKey(a));
        keys.add(nameKey(primaryArtist(a)));
    }
    keys.delete('');
    if (!keys.size) return title;
    SEPARATOR.lastIndex = 0;
    let m;
    while ((m = SEPARATOR.exec(title))) {
        const head = title.slice(0, m.index);
        const rest = title.slice(m.index + m[0].length).trim();
        if (!rest) break;
        if (keys.has(nameKey(head)) || keys.has(nameKey(primaryArtist(head)))) {
            // "Artist_Song_Name": underscores stood for every space
            return m[0].includes('_') && !/\s/.test(rest) ? rest.replace(/_+/g, ' ') : rest;
        }
        if (m[0].length === 0) SEPARATOR.lastIndex += 1;
    }
    return title;
}

/** The title with every noise bracket group taken out ("(…)", "[…]", "{…}", not nested). */
function dropNoiseGroups(title) {
    return title.replace(/\s*[([{]([^()[\]{}]*)[)\]}]/g, (whole, inner) => (isNoiseGroup(inner) ? '' : whole));
}

/**
 * The song's own title from a video's name: { title, changed }. `artists`: the names the leading artist may be (the
 * song's artist tag, the recording's credit). A title that would be emptied is left as it is.
 */
function cleanVideoTitle(title, artists = []) {
    const original = String(title || '').trim();
    const trailingCopy = /\s*\([1-3]\)$/;                                  // "(1)": a download's duplicate
    let t = dropNoiseGroups(original.replace(trailingCopy, '')).replace(/\s{2,}/g, ' ').trim();
    t = dropArtist(t, Array.isArray(artists) ? artists : [artists]);
    t = dropNoiseGroups(t.replace(trailingCopy, '')).replace(/\s{2,}/g, ' ').replace(/\s+[-|_]\s*$/, '').trim();
    if (!t) return { title: original, changed: false };
    return { title: t, changed: t !== original };
}

/** A yt-dlp file name ends in the video's id: "Song [dQw4w9WgXcQ].m4a". */
const VIDEO_ID = /\[[A-Za-z0-9_-]{11}\]\s*(\.[a-z0-9]+)?$/i;

/** Whether a song looks like a YouTube download: its title holds a video's name, or its file name a video id. */
function isVideoDownload({ title = '', artist = '', file = '' } = {}, artists = []) {
    if (file && VIDEO_ID.test(String(file).split(/[\\/]/).pop())) return true;
    return cleanVideoTitle(title, [artist, ...artists]).changed;
}

/** The duration slack for a YouTube download, in seconds: 20 s or 10 % of the recording, whichever is more. */
function youtubeSlack(recordingSeconds) {
    return Math.max(20, Math.round((recordingSeconds || 0) * 0.1));
}

module.exports = { cleanVideoTitle, isVideoDownload, youtubeSlack, isNoiseGroup };
