/* The playing song's wave (operator, Thu 03 Dec 2026; was five dB strips): three layered spline waves, Siri-like.
   Keyed on more than the level:
     bands     five frequency bands' level (dB)        the wave's shape along its length
     flux      the spectrum's rise frame to frame      onsets (drums, attacks): a swell, and the phase jumps ahead
     centroid  where the energy sits (brightness)      more ripples and faster drift for bright passages
     RMS       the waveform's loudness                 overall height
   Control points through quadratic midpoint curves (no sharp peaks), both ends pinned to the baseline (the wave rises
   out of a flat line and tapers back), each layer with its own phase, speed and damping.
   Shared since Tue 08 Dec 2026 by the playing row's meter (tracks.js: a lens, mirrored about the middle) and the
   visualizer along the bottom of the window (player.js: rising from the bottom edge, not mirrored). Each canvas has
   its own wave: the level smoothing is per frame drawn. */
(function () {
    const BANDS = [[1, 3], [3, 8], [8, 20], [20, 50], [50, 120]];   // FFT bins (512-point: ~90 Hz each)
    const FLOOR_DB = -88, RANGE_DB = 58;                            // -88 dB = rest, -30 dB = full
    const LAYERS = [                                                // back to front
        { color: 'rgba(77, 238, 234, 0.55)', phase: 2.1, speed: 0.55, cycles: 1.3, rise: 0.22, fall: 0.05, scale: 1.0 },
        { color: 'rgba(176, 124, 255, 0.65)', phase: 1.0, speed: 0.85, cycles: 1.9, rise: 0.38, fall: 0.09, scale: 0.9 },
        { color: 'rgba(255, 255, 255, 0.7)', phase: 0.0, speed: 1.25, cycles: 2.5, rise: 0.6, fall: 0.16, scale: 0.62 },
    ];

    /** Mirrored: a closed lens about `base`. Not mirrored: the curve over `base`, closed along it. */
    function path(ctx, xs, ys, base, mirror) {
        const n = xs.length;
        ctx.beginPath();
        ctx.moveTo(xs[0], base - ys[0]);
        for (let i = 1; i < n - 1; i++) ctx.quadraticCurveTo(xs[i], base - ys[i], (xs[i] + xs[i + 1]) / 2, base - (ys[i] + ys[i + 1]) / 2);
        ctx.lineTo(xs[n - 1], base - ys[n - 1]);
        if (mirror) {
            for (let i = n - 2; i > 0; i--) ctx.quadraticCurveTo(xs[i], base + ys[i], (xs[i] + xs[i - 1]) / 2, base + (ys[i] + ys[i - 1]) / 2);
            ctx.lineTo(xs[0], base + ys[0]);
        } else {
            ctx.lineTo(xs[0], base);
        }
        ctx.closePath();
    }

    /**
     * createWave({ points, mirror, cycles, line }): draw(ctx, W, H, analyser, playing) draws one frame and returns
     * whether anything moved. `points` control points (the two ends included); `cycles` multiplies the ripples (a
     * wide canvas wants more); `line` draws the baseline the wave grows out of.
     */
    function createWave({ points = 13, mirror = true, cycles = 1, line = true } = {}) {
        let db = null, prev = null, td = null;
        const levels = LAYERS.map(() => new Float32Array(BANDS.length));
        const target = new Float32Array(BANDS.length);
        let kick = 0, bright = 0, loud = 0, phase = 0, last = performance.now();
        const xs = new Float32Array(points), ys = new Float32Array(points);

        function draw(ctx, W, H, an, playing = true) {
            const now = performance.now();
            const dt = Math.min(0.1, (now - last) / 1000);
            last = now;
            if (an && (!db || db.length !== an.frequencyBinCount)) {
                db = new Float32Array(an.frequencyBinCount);
                prev = new Float32Array(an.frequencyBinCount).fill(FLOOR_DB);
                td = new Float32Array(an.fftSize);
            }
            let flux = 0, wsum = 0, csum = 0, rms = 0;
            const live = an && playing;
            if (live) {
                an.getFloatFrequencyData(db);
                an.getFloatTimeDomainData(td);
                for (let k = 1; k < 120 && k < db.length; k++) {
                    const v = Number.isFinite(db[k]) ? db[k] : FLOOR_DB;
                    flux += Math.max(0, v - prev[k]);
                    prev[k] = v;
                    const lin = Math.pow(10, v / 20);
                    wsum += lin;
                    csum += lin * k;
                }
                for (let k = 0; k < td.length; k++) rms += td[k] * td[k];
                rms = Math.sqrt(rms / td.length);
            }
            BANDS.forEach(([lo, hi], i) => {
                let sum = 0, n = 0;
                if (live) for (let k = lo; k < hi && k < db.length; k++) { if (Number.isFinite(db[k])) { sum += db[k]; n++; } }
                target[i] = n ? Math.min(1, Math.max(0, (sum / n - FLOOR_DB) / RANGE_DB)) : 0;
            });
            kick = Math.max(kick * Math.pow(0.02, dt), Math.min(1, flux / 260));        // an onset decays in ~1 s
            bright += ((wsum > 1e-6 ? Math.min(1, csum / wsum / 40) : 0) - bright) * Math.min(1, dt * 3);
            loud += (Math.min(1, rms * 5) - loud) * Math.min(1, dt * 8);
            phase += dt * (2.2 + 5 * kick + 2.5 * bright);

            const base = mirror ? H / 2 : H;
            ctx.clearRect(0, 0, W, H);
            if (line) {
                ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';         // the line the wave grows out of
                ctx.fillRect(0, mirror ? base - 0.5 : base - 1, W, 1);
            }
            ctx.globalCompositeOperation = 'lighter';               // overlapping layers add up, like light
            const reach = mirror ? H / 2 - 0.5 : H - 1;
            const gain = (0.35 + 0.65 * loud) * (1 + 0.55 * kick) * reach;
            let any = false;
            LAYERS.forEach((L, li) => {
                const lv = levels[li];
                for (let i = 0; i < lv.length; i++) lv[i] += (target[i] - lv[i]) * (target[i] > lv[i] ? L.rise : L.fall);
                for (let j = 0; j < points; j++) {
                    const u = j / (points - 1);
                    xs[j] = u * W;
                    // the bands spread along the inner points; ends pinned (taper)
                    const f = u * (lv.length - 1), i0 = Math.floor(f), i1 = Math.min(lv.length - 1, i0 + 1);
                    const band = lv[i0] + (lv[i1] - lv[i0]) * (f - i0);
                    const taper = Math.pow(Math.sin(Math.PI * u), 1.6);
                    const ripple = Math.sin(phase * L.speed + L.phase + u * Math.PI * 2 * L.cycles * cycles * (1 + bright));
                    ys[j] = j === 0 || j === points - 1 ? 0 : Math.abs(band * taper * ripple) * gain * L.scale;
                    if (ys[j] > 0.6) any = true;
                }
                ctx.fillStyle = L.color;
                path(ctx, xs, ys, base, mirror);
                ctx.fill();
            });
            ctx.globalCompositeOperation = 'source-over';
            return any;
        }
        return { draw };
    }

    window.Wave = { createWave, BANDS, LAYERS };
})();
