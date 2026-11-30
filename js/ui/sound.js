window.Game = window.Game || {};

(function () {
    var KEY = "thirtyfive.sound";

    var ctx = null;
    var master = null;
    var noise = null;
    var on = true;
    var broken = false;

    /* The recorded sounds, by what they are for. They load once the first
       tap has opened the audio; until one has, the moment goes quiet. */
    var FILES = {
        merge1: "merge-1", merge2: "merge-2", merge3: "merge-3",
        merge4: "merge-4", merge5: "merge-5", merge6: "merge-6",
        blast: "bomb-explosion", ready: "bomb-ready", aim: "bomb-aim-loop",
        // the fuse stages loop, so they stay WAV: an MP3's lead-in silence
        // would put a hitch in the beat each time round
        fuse1: "bomb-fuse-1.wav", fuse2: "bomb-fuse-2.wav", fuse3: "bomb-fuse-3.wav",
        columnDrop: "column-drop", columnBlast: "column-explosion",
        over: "game-over", score: "score",
        button: "gui-button", enter: "gui-enter", close: "gui-close"
    };
    var buffers = {};
    var loading = false;
    var aiming = null;
    var ticking = null;       // the fuse stage sounding now
    var lastTick = "";        // which bomb at which turn last sounded

    var SCALE = [
        261.63, 293.66, 329.63, 392.0, 440.0,
        523.25, 587.33, 659.25, 783.99, 880.0,
        1046.5, 1174.66, 1318.51
    ];

    function step(i) {
        return SCALE[Math.max(0, Math.min(SCALE.length - 1, i))];
    }

    function ensure() {
        if (ctx || broken) return ctx;

        var Ctor = window.AudioContext || window.webkitAudioContext;
        if (!Ctor) {
            broken = true;
            return null;
        }

        try {
            ctx = new Ctor();
            master = ctx.createGain();
            master.gain.value = 1;
            master.connect(ctx.destination);
        } catch (err) {
            broken = true;
            ctx = null;
        }

        return ctx;
    }

    var synthBus = null;
    function synth() {
        if (!synthBus) {
            synthBus = ctx.createGain();
            synthBus.gain.value = 0.2;
            synthBus.connect(master);
        }
        return synthBus;
    }

    function load() {
        if (loading || !ctx || !window.fetch) return;
        loading = true;
        Object.keys(FILES).forEach(function (name) {
            var file = FILES[name];
            window.fetch("sounds/" + (file.indexOf(".") === -1 ? file + ".mp3" : file))
                .then(function (res) { return res.arrayBuffer(); })
                .then(function (data) {
                    // the callback form, for older Safari
                    ctx.decodeAudioData(data, function (buffer) {
                        buffers[name] = buffer;
                    }, function () {});
                })
                .catch(function () {});
        });
    }

    /* a recorded sound; `loop` keeps it going until stop(), `trim` skipping
       that much at either end of each time round (an MP3's padding) */
    function play(name, o) {
        o = o || {};
        if (!on || !ensure() || !buffers[name]) return null;

        var src = ctx.createBufferSource();
        src.buffer = buffers[name];
        var gain = ctx.createGain();
        gain.gain.value = o.gain || 1;
        src.connect(gain);
        gain.connect(master);

        var trim = o.loop ? (o.trim === undefined ? 0.03 : o.trim) : 0;
        if (o.loop) {
            src.loop = true;
            src.loopStart = trim;
            src.loopEnd = src.buffer.duration - trim;
        }
        src.start(ctx.currentTime + (o.at || 0), trim);
        return { src: src, gain: gain };
    }

    function stop(voice) {
        if (!voice || !ctx) return;
        var now = ctx.currentTime;
        voice.gain.gain.setValueAtTime(voice.gain.gain.value, now);
        voice.gain.gain.linearRampToValueAtTime(0, now + 0.12);
        try { voice.src.stop(now + 0.14); } catch (err) { /* already stopped */ }
    }

    function hiss() {
        if (noise) return noise;
        var frames = Math.floor(ctx.sampleRate * 0.5);
        noise = ctx.createBuffer(1, frames, ctx.sampleRate);
        var data = noise.getChannelData(0);
        for (var i = 0; i < frames; i++) {
            data[i] = Math.random() * 2 - 1;
        }
        return noise;
    }

    function tone(o) {
        if (!on || !ensure()) return;

        var now = ctx.currentTime + (o.at || 0);
        var len = o.len || 0.18;
        var peak = o.gain || 0.3;

        var osc = ctx.createOscillator();
        var gain = ctx.createGain();

        osc.type = o.type || "triangle";
        osc.frequency.setValueAtTime(o.freq, now);
        if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, now + len);

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(peak, now + 0.014);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + len);

        osc.connect(gain);
        gain.connect(synth());
        osc.start(now);
        osc.stop(now + len + 0.03);
    }

    function crunch(o) {
        if (!on || !ensure()) return;

        var now = ctx.currentTime + (o.at || 0);
        var len = o.len || 0.2;

        var src = ctx.createBufferSource();
        src.buffer = hiss();

        var band = ctx.createBiquadFilter();
        band.type = o.filter || "bandpass";
        band.frequency.value = o.freq || 900;
        band.Q.value = o.q || 0.9;

        var gain = ctx.createGain();
        gain.gain.setValueAtTime(o.gain || 0.3, now);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + len);

        src.connect(band);
        band.connect(gain);
        gain.connect(synth());
        src.start(now);
        src.stop(now + len);
    }

    /* a merge climbs a sound with each link of the chain, up to the sixth;
       the 100, the top of the ladder, always takes the top one */
    function joined(piece, chain) {
        if (piece && piece.id === Game.Pieces.top().id) chain = 6;
        play("merge" + Math.max(1, Math.min(6, chain)));
    }

    /* the bomb booms; the column bomb, which falls in and waits for a merge
       beside it as infinity once did, goes off with infinity's explosion */
    function blasted(step) {
        stop(ticking);
        ticking = null;
        var took = step.took || [];
        var column = took.indexOf(Game.Pieces.column.id) !== -1;
        var bomb = took.indexOf(Game.Pieces.bomb.id) !== -1;
        if (column) play("columnBlast");
        if (bomb || !column) play("blast");
    }

    function broke(count) {
        for (var i = 0; i < Math.min(count, 4); i++) {
            crunch({
                at: i * 0.045,
                freq: 620 + Math.random() * 500,
                len: 0.16,
                gain: 0.26
            });
        }
    }

    function cashed() {
        [0, 2, 4, 7].forEach(function (n, i) {
            tone({ freq: step(n + 5), at: i * 0.06, len: 0.26, gain: 0.2 });
        });
    }

    /* A piece landing: a small stomp, low and soft. A thump that drops in
       pitch, starting high enough for a phone's speaker to carry it, under
       a muffled scuff, the foot meeting the floor. Never quite the same
       twice, and a little heavier when several land at once. */
    function landed(count) {
        var heavy = Math.min(1, 0.7 + count * 0.15);
        var lean = 0.92 + Math.random() * 0.16;
        tone({ freq: 125 * lean, to: 46, type: "sine", len: 0.17, gain: 1.4 * heavy });
        tone({ freq: 250 * lean, to: 90, type: "sine", len: 0.06, gain: 0.3 * heavy });
        crunch({ filter: "lowpass", freq: 420, q: 0.7, len: 0.05, gain: 0.8 * heavy });
    }

    function fuse(at, of) {
        crunch({
            freq: 1500 + (at / Math.max(1, of)) * 1700,
            len: 0.05,
            q: 3.4,
            gain: 0.11
        });
    }

    /* the end card: a lost run sounds its end, a won one adds up its score */
    function over(detail) {
        play(detail && detail.reason === "won" ? "score" : "over");
    }

    function onMerged(detail) {
        var s = detail.step;

        if (s.type === "merge") {
            joined(Game.Pieces.byId(s.piece), detail.chain || s.chain || 1);
            return;
        }

        if (s.type === "blast") {
            blasted(s);
            return;
        }

        if (s.type === "cash") {
            cashed();
            return;
        }

        if (s.type === "clear") {
            if (s.points) cashed();
            else broke(s.cells.length);
        }
    }

    function button() {
        var node = document.querySelector("[data-sound]");
        if (!node) return;

        function paint() {
            node.innerHTML = Game.Icons.svg(on ? "sound" : "mute");
            node.setAttribute("aria-pressed", on ? "false" : "true");
            node.setAttribute(
                "aria-label",
                on ? "Turn sound off" : "Turn sound on"
            );
            node.classList.toggle("is-off", !on);
        }

        node.addEventListener("click", function () {
            on = !on;
            Game.Storage.write(KEY, { on: on });
            if (!on) {
                stop(aiming);
                aiming = null;
                stop(ticking);
                ticking = null;
                lastTick = "";
            } else {
                fuses();
            }
            paint();
            if (on) play("button");
        });

        paint();
    }

    function tapped(event) {
        var t = event.target;
        if (!t || !t.closest || t.closest("[data-sound]")) return;

        if (t.closest("#howSkip, #howShut, #aboutShut") ||
            (t.id === "about")) return play("close");
        if (t.closest("#howBtn, #aboutBtn, #over")) return play("enter");
        if (t.closest(".dial")) return;          // the bomb has its own sounds
        if (t.closest("button, #how")) play("button");
    }

    /* A bomb on the board ticks, faster as its fuse burns: the slow stage
       loops from when it lands, the faster one from the next drop, the
       fastest from the drop after until it goes off. With more than one, the
       nearest to going off. Checked after every move, as soon as the fuse
       has burnt, so a quick run of drops still steps through every stage. */
    function fuses() {
        var bomb = Game.Pieces.bomb.id;
        var hot = null;
        Game.Board.cells().forEach(function (cell) {
            if (cell.piece !== bomb) return;
            if (!hot || (cell.fuse || 0) > (hot.fuse || 0)) hot = cell;
        });
        if (!hot) {
            stop(ticking);
            ticking = null;
            lastTick = "";
            return;
        }
        // placing it burns the first turn: slow as it lands, then faster
        var stage = "fuse" + Math.max(1, Math.min(3, hot.fuse || 0));
        if (stage === lastTick && ticking) return;
        lastTick = stage;
        stop(ticking);
        ticking = play(stage, { loop: true, trim: 0 });
    }

    var wasReady = false;
    function charged(detail) {
        if (detail.name !== "bomb") return;
        if (detail.ready && !wasReady) play("ready");
        wasReady = !!detail.ready;
    }

    function armed(detail) {
        if (detail.name === "bomb") {
            if (!aiming) aiming = play("aim", { loop: true });
        } else {
            stop(aiming);
            aiming = null;
        }
    }

    Game.Sound = {
        start: function () {
            var saved = Game.Storage.read(KEY);
            if (saved && typeof saved.on === "boolean") on = saved.on;

            ["pointerdown", "keydown"].forEach(function (kind) {
                window.addEventListener(kind, function () {
                    if (!ensure()) return;
                    if (ctx.state === "suspended") ctx.resume();
                    load();
                });
            });
            document.addEventListener("click", tapped, true);

            Game.Events.on("board:merged", onMerged);
            Game.Events.on("board:landed", function (d) {
                // a column bomb falling in from the top has its own drop
                if ((d.fellIn || []).indexOf(Game.Pieces.column.id) !== -1) {
                    play("columnDrop");
                    return;
                }
                landed(d.count || 1);
            });
            Game.Events.on("board:fuse", function (d) {
                fuse(d.step, d.of);
            });
            Game.Events.on("game:found", function () { play("score"); });
            Game.Events.on("game:shown", over);
            Game.Events.on("charge:change", charged);
            Game.Events.on("charge:armed", armed);
            Game.Events.on("game:placed", fuses);
            Game.Events.on("game:over", function () {
                stop(ticking);
                ticking = null;
                lastTick = "";
            });
            Game.Events.on("game:started", function () {
                stop(aiming);
                aiming = null;
                stop(ticking);
                ticking = null;
                lastTick = "";
                wasReady = false;
            });

            button();
        }
    };
})();
