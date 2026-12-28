# Analog TV signal simulator: design

Status: approved 2026-12-24. All project text (UI, docs, comments, commits) is in English.
Items marked **(builder's call)** were not specified by the owner and can change.

## 1. Intent

A web app that converts a source video into a real PAL or NTSC signal, lets the user damage it, and decodes it again. Two equal purposes:

- **Aesthetics:** a faithful analog look (and later sound) that comes from the signal, not from a filter.
- **Learning:** try individual influences and watch what they do to the signal.

## 2. Goals and limits

**Goals**

- Runs in the browser on iPhone 15 Pro (iOS 26+) and on desktop.
- Video never leaves the device; there is no server.
- Every impairment can be enabled on its own, and an experiment can be repeated exactly.
- The signal can be inspected at every point of the chain.

**Out of scope:** video editing, SECAM, input from real analog hardware, a fallback for browsers without WebGPU (they get a clear message).

**What would be a failure:** artifacts painted over the picture instead of arising in the signal, or controls whose physical meaning is unclear.

## 3. Approaches considered

| Approach | Advantage | Drawback |
|---|---|---|
| A. Composite signal only | simple, fast | no antenna reception, no shared picture/sound faults |
| **B. Whole TV channel (chosen)** | most physics, one channel for picture and sound | most work, highest load |
| C. Build on ntsc-rs / pal-rs | quick path to the retro look | shared channel and probes would have to be added |

## 4. Steps

1. **Composite signal** (detailed below): PAL and NTSC, impairments, live preview, probes. Sound still plays unprocessed.
2. **TV channel:** AM vision, FM sound on its own carrier, antenna, reflections, tuning, picture buzz in the sound.
3. **Export and presets:** MP4, saved settings, home-screen install, Studio and Lab modes.
4. **VHS:** FM luma recording, colour-under (about 627 kHz PAL, 629 kHz NTSC), time-base errors, dropouts, head switching, tracking, generation loss, linear and Hi-Fi sound.

VHS slots in between the encoder and the channel, so a tape can be played over a cable or "broadcast".

## 5. Step 1 in detail

### 5.1 Chain

    video -> field sampling -> ENCODER -> IMPAIRMENTS -> DECODER -> screen
                                  |            |            |
                                probe        probe        probe

Every block reads and writes the same format: one frame of composite voltage as a contiguous run of samples. Blocks can therefore be bypassed, reordered and added.

### 5.2 Standards

| | PAL (B/G, D/K) | NTSC M |
|---|---|---|
| Lines / fields per second | 625 / 50 | 525 / 59.94 |
| Subcarrier | 4.43361875 MHz | 3.579545 MHz |
| Sampling (4x subcarrier) | 17.734475 MHz | 14.31818 MHz |
| Samples per frame | 709,379 | 477,750 |
| Samples per line | 1135.0064 | 910 |

PAL has no whole number of samples per line, so a frame is stored as one run and line positions are computed. Subcarrier phase continues across frames; otherwise dot crawl would not move correctly.

### 5.3 Encoder

- Source is fitted to 4:3 by cropping or letterboxing, then split into interlaced fields by time.
- RGB becomes luma plus colour components (U/V for PAL, I/Q for NTSC) with limited bandwidth.
- Sync pulses, blanking and colour burst are added. PAL alternates the V phase line by line.

### 5.4 Impairments

Noise (as SNR in dB), bandwidth limit, reflection (delay, strength, polarity), interfering carrier (frequency, strength), 50/60 Hz mains hum, static and luma-dependent subcarrier phase error, signal level and saturation, line jitter and sync attenuation.

Noise is a function of a chosen seed, the frame number and the sample number, so equal settings give an equal result.

### 5.5 Decoder

- **Sync:** edges are found in the received signal and pass through an adjustable flywheel loop, so tearing and rolling arise by themselves.
- **Luma/chroma separation:** notch or comb filter.
- **PAL:** simple decoder (Hanover bars) or delay line (phase error becomes loss of saturation).
- **NTSC:** hue control.
- Automatic gain: on the antenna by the carrier at the sync tips, as in a television. On the video input it is off by default; it can measure the sync depth, as recorders and capture cards do, and is then misled by clipped sync.
- Colour killer, switchable.

### 5.6 Probes

Oscilloscope of a selected line, spectrum, vectorscope. A probe can attach after the encoder, after the impairments, or inside the decoder.

### 5.7 Interface

    PHONE                       DESKTOP
    +------------------+        +----------------------+-------------+
    |     picture      |        |                      | Standard    |
    +------------------+        |       picture        | Encoder     |
    | probe (hideable) |        |                      | Impairments |
    +------------------+        +----------------------+ Decoder     |
    | Std | Impair | ..|        |        probe         |             |
    | controls         |        +----------------------+-------------+
    +------------------+

- Holding the picture shows the original.
- Every control has a unit, a default and a short explanation of what it physically changes.
- Built-in test patterns (EBU and SMPTE colour bars, a circle card after the PM5544, frequency sweep, rings) work without a video.

### 5.8 Display

- **Visible area:** cropped like a home TV, the exact picture, or the full signal with blanking, sync pulses and burst. The picture itself always stays 4:3. Blanking can be brightened so that sync pulses stand out.
- **Scanlines:** each line is a soft stripe that widens with brightness and keeps its light output. Steady lines stay in place; interlaced ones alternate with the fields and leave an adjustable afterglow. They are drawn at the real pixels of the screen and soften when there are too few of them.

## 5b. Steps 2 to 4 as built

The owner asked for the remaining steps in one go. Decisions made while building **(builder's call)**:

- **Order:** encoder, tape, impairments, channel, decoder. A tape can be played over a cable or broadcast.
- **Tape:** real FM recording of luma with emphasis, clipping, limiter and discriminator, so noise, sparkles and streaks follow from the carrier level. Colour is linear on tape and is simulated at its own baseband. The mechanics (timing, tracking, head switch, dropouts) are computed per frame on the CPU from the seed. Copies repeat the whole pass.
- **Channel:** complex baseband around the vision carrier, sampled at 4x subcarrier. Negative AM, Nyquist slope, intercarrier FM sound. Mistuning shifts the receiver filter. Sound is demodulated on the CPU from a decimated carrier.
- **Sound:** stereo, in blocks of one TV frame, read slightly ahead of the picture to stay in sync.
  - Air, PAL: A2 with a second FM carrier 15.5 lines from the first (sum on the first, right side and a 54.7 kHz pilot on the second). Above the first in B/G, below it in D/K. System I stays mono, because its stereo was digital.
  - Air, NTSC: BTSC multiplex on the one carrier: sum, 15.7 kHz pilot, companded difference at 31.5 kHz. A plain 2:1 compander stands in for dbx.
  - The receiver measures pilot and noise and switches between stereo and mono.
  - Tape: linear mono, linear stereo (two half tracks, 3 dB more hiss, crosstalk, azimuth error) or Hi-Fi (one FM carrier per side with compander, computed at the audio rate from the level of the carrier). When Hi-Fi loses its carriers, it falls back to the linear track.
- **Export:** a separate, unhurried run through the same chain. H.264 and AAC where the browser can encode them. Up to 4K, either 2880 pixels wide or centred in 3840 × 2160. The file is written to private storage on the disk, and stays in memory only where that is missing. Video files store colour with half the resolution of brightness, so the page warns when the mask is too fine for the chosen size.
- **Not built:** adjacent-channel interference, NICAM, chroma crosstalk between tape tracks, NTSC hue drift.

## 5c. Speed

- Frame and line counts are constants in the shaders, and sample positions wrap by comparison. Integer division inside filter loops was the main cost.
- Filters read their stretch of the signal once into workgroup memory and fold symmetric coefficients. Where the subcarrier or the filter is zero at every other sample, those terms are left out.
- Memory traffic is kept low: values are computed where they are used instead of stored in between, complex values are packed into 16-bit floats, and tape colour is stored at a quarter of the sample rate. The antenna signal and the finished components are only stored for a probe.
- Stages that look at all lines fetch them with many threads into workgroup memory; prefix sums are parallel.
- **Smooth motion:** every field takes the picture of its own moment, so motion runs at 50 or 60 pictures a second. The app decodes the video itself for normal play and pause, because a video element decides by its own timer which pictures it hands over, and Safari leaves some out. The element remains for searching and as a fallback.
- **Field rate:** a field gets a whole number of screen refreshes, if that changes the rate by at most 21 %. PAL then runs at 60 fields a second on a 60 Hz screen. Only the pace of noise, hum and tape faults changes with it; the video is looked up by time and the sound has its own clock. A device that is too slow returns to the exact rate first, then to one field.
- **Picture tube:** the decoded frame is kept once in linear light. For every screen pixel, `tube.wgsl` bends the place on the glass, takes back the deflection errors, reads the beams there (separately for red, green and blue when they do not converge) and applies the mask. Mask patterns are sums of waves that fade before the screen gets too coarse for them, so there is no moire. Glow and beam load come from a small blurred copy. Around the curved glass, a rim and a sloping frame catch light from the same blurred copy. The canvas has exactly as many pixels as the screen, up to 3840 across.
- **Moving beam:** on a screen with at least 100 Hz, a field is drawn aside once and then lit up from top to bottom, a part with every refresh. A place shines at full strength for a time that follows from its brightness, so the light per field is exact at any refresh rate. The signal itself still changes only 50 or 60 times a second. Every line gets the same flash, only at another moment, so that a slowly reacting LCD shows no bands; a soft edge is an option for faster screens. The work for a frame is spread over several refreshes and finished two fields ahead, because a refresh lasts only 4 ms at 240 Hz. Fields drift by one refresh in a minute, which keeps an LCD from holding an image. Export does not contain it, because a video cannot fix the refresh rate.
- **One field:** steady scanlines over film only show the first field, so only that one is computed. The picture is the same. A probe needs both fields.
- **Preview quality:** Exact always computes what is shown, Fast always one field, Auto switches to one field when fewer than 88 % of the frames are reached. Export is always exact.
- **Sound does not wait for the picture.** It is computed for every frame. The effect of the channel is learned from the last received frame and applied to the current carrier.
- The Performance section measures the device with typical looks and says what it can handle.

## 5d. Help and modes

- `help.ts` describes for every setting the signal it works on, how it is simulated and what to look for. It is shown next to the setting and in the help window. A test makes sure that no stage is missing.
- Studio hides settings, not effects: a line below the picture names the stages in use and leads to the Lab.

## 5e. Movement of the tape

Time-base errors, wow and flutter come from seeded random curves on several time scales, without periodic parts. A test limits how much energy any two frequencies may hold.

## 5f. Operating the recorder

- **Rewinding** decodes backwards group by group (`rewinder.ts`): each group of pictures from its key picture on, and some of them go to the GPU, to be shown in reverse order. Films often have ten seconds in one group, so up to 75 small pictures of it are kept. The next group begins early enough, and its pictures only appear when all of them are there. The app measures how fast the device decodes. If it is too slow, it first leaves out pictures that no other one needs, then the end of a group. A search begins at 3× and gets faster with every press, up to 9×.
- **Pause and search** follow from the path of the heads across the tracks (`head-path.ts`). A head reads only tracks of its own tilt, so at n times speed it meets (n - 1) / 2 bars of noise, one more backwards. The picture between the bars comes from different moments. A still picture shows one field twice, half a line apart, with noise at the edges unless there are four heads. The sound is muted, and after every change of speed the servo needs about half a second.
- The video element runs at the search speed. Where a browser cannot do that, and always for rewinding, the app jumps through the video. At the beginning of the tape, rewinding changes to playback.
- Only the last copy is affected. An export is always one uninterrupted playback.
- **On-screen display:** status, tape speed and counter from a character generator, inserted into the composite signal as it leaves the recorder and locked to the sync of the tape. It can disappear five seconds after playback has started; Play brings it back.

## 6. Technology (builder's call)

- TypeScript and Vite; signal processing in WebGPU compute shaders.
- A plain CPU reference implementation used by tests; GPU results are compared with it.
- Static site on GitHub Pages.
- When the device cannot keep up, the preview drops frames but never simplifies the signal.

## 7. Order of work

Speed test on iPhone 15 Pro first (target: a PAL frame within 40 ms), then CPU reference, GPU version, video input, impairments, probes and interface. If the speed test fails, decide on a lower preview rate or shorter filters before continuing.

## 8. Step 1 is done when

- Colour bars pass a clean chain with no visible hue change in PAL and NTSC.
- A phase error shifts hue in NTSC, reduces saturation in PAL with a delay line, and creates bars in simple PAL.
- A fine monochrome pattern near the subcarrier creates false colour.
- Equal settings and seed give an equal picture on the same device.
- A video from the photo library plays on iPhone 15 Pro and in current desktop Chrome.

## 9. Risks

- **iPhone performance is unmeasured**, hence the speed test comes first.
- The development environment has no real GPU. Tests check correctness; speed and look are checked on the owner's devices.
