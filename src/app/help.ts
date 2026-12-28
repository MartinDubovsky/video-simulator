/** Explains what is simulated and on which signal. Keyed by the block ids of controls.ts. */
export interface HelpEntry {
  /** The signal that is worked on. */
  signal: string;
  /** How the fault or stage is simulated. */
  how: string;
  /** What to look for, and where a probe shows it. */
  see: string;
}

const COMPOSITE = 'Composite video, 17.7 (PAL) or 14.3 (NTSC) million samples per second';
const LUMA_FM = 'FM carrier of the VHS brightness signal, 3.8 to 4.8 MHz (PAL) or 3.4 to 4.4 MHz (NTSC)';
const RADIO = 'Radio signal around the vision carrier: brightness and colour up to 6 MHz above it, then the sound carrier';

export const HELP: Record<string, HelpEntry> = {
  standard: {
    signal: 'Everything',
    how: 'Sets the number of lines and frames, the colour subcarrier (4.43 or 3.58 MHz), the sync pulses and the way colour is coded. The signal is sampled at exactly four times the subcarrier.',
    see: 'The same phase error gives wrong hues in NTSC and only paler colours in PAL.',
  },
  motion: {
    signal: 'Pictures before the encoder',
    how: 'A frame consists of two fields with every other line. Film cuts both from one picture. Video takes a new picture for the second field, 20 ms (PAL) or 17 ms (NTSC) later, as TV cameras do. A tube shows every field equally long. Most screens refresh 60 times a second, so with Match screen PAL also runs at 60 fields a second in the preview; the video and the sound keep their speed.',
    see: 'Movement is twice as smooth in Video. With Exact on a 60 Hz screen, PAL stutters ten times a second.',
  },
  chroma: {
    signal: 'Colour difference signals: U and V in PAL, I and Q in NTSC',
    how: 'A low-pass filter limits both, then they modulate two phases of the subcarrier, which is added to the brightness.',
    see: 'Coloured edges smear sideways while brightness stays sharp. Compare the spectrum around the subcarrier.',
  },
  tape: {
    signal: `${LUMA_FM}, plus colour at 627 kHz`,
    how: 'Brightness is boosted at high frequencies and changes the frequency of a carrier. Playback adds noise, filters the band of the heads, limits the carrier and measures its frequency again. Colour keeps only about 500 kHz of bandwidth. Every copy repeats all of this, so the losses add up.',
    see: 'Less detail, soft colours, streaks after bright edges. In the spectrum after the tape, everything above about 3 MHz except the colour is gone.',
  },
  condition: {
    signal: `${LUMA_FM}: its strength`,
    how: 'Wear adds noise to the carrier and cuts short holes into it. A tracking error weakens it in a band of the picture, where the head leaves its track. Where noise is stronger than the carrier, the demodulator jumps, which gives streaks and sparkles rather than even snow.',
    see: 'Black and white streaks, a noisy band in the lower part, colour noise.',
  },
  timebase: {
    signal: 'Time axis of the played-back signal, and the tape speed under the sound head',
    how: 'Random movement on several time scales, from slow wander to fast vibration, shifts every line. It never repeats. The heads change over 6.5 lines before the vertical sync, where the timing jumps and then settles. The linear sound track changes its pitch in the same random way: slowly as wow, quickly as flutter.',
    see: 'Wobbling verticals and a bent bottom or top edge. Hear it with the test tone.',
  },
  doc: {
    signal: `${LUMA_FM}: moments when it is missing`,
    how: 'When the carrier falls below 30 %, the recorder repeats the signal from two lines before (PAL) or one line before (NTSC), so that the colour phase still fits.',
    see: 'Switch it off with high wear: the holes turn into bright and dark streaks.',
  },
  deck: {
    signal: `${LUMA_FM}: its strength along the path of the heads`,
    how: 'Tracks lie side by side, one field each, written alternately by two heads with differently tilted gaps. A head reads only tracks of its own tilt. When the tape stands or runs fast, the head crosses tracks, and in between only noise is left. Search begins at 3× and gets faster with every press. At 7× it crosses 6 tracks forwards and 8 backwards, which makes 3 and 4 bars. Each strip between them comes from another moment. The sound is muted, as in real recorders.',
    see: 'Search during fast movement: the strips do not fit together. Pause with 2 heads leaves noise at the top and bottom, 4 heads almost none. In LP and EP the strips are also shifted sideways.',
  },
  osd: {
    signal: 'Composite video leaving the recorder',
    how: 'A character generator, locked to the sync pulses of the tape, replaces the signal at the dots of its letters.',
    see: 'The letters stay clean on a worn tape and wobble along with the picture. Add noise in Impairments or a weak antenna, and they get noisy too.',
  },
  tapeAudio: {
    signal: 'Sound: a magnetic track at the tape’s edge, or the rotating heads',
    how: 'The linear track is a filter at 10, 7 or 4.8 kHz depending on tape speed, with hiss, saturation and changing pitch. For stereo it is split in two: 3 dB more hiss, 30 dB between the sides, and a leaning head reads one side slightly later. Hi-Fi has one FM carrier per side and a compander that halves the dynamics on tape. Dropouts, poor tracking and the change of heads cut into the carriers; the higher one, on the right, fails first.',
    see: 'Linear: dull sound and hiss. Hi-Fi with a growing tracking error: a buzz at 50 or 60 Hz, first on the right, then a drop to the mono track. The line above the controls shows stereo or mono.',
  },
  noise: {
    signal: COMPOSITE,
    how: 'Adds an independent random value to every sample. The ratio compares white with the noise over the whole sampled band.',
    see: 'Fine snow in brightness. The decoder also turns noise near the subcarrier into large coloured blotches.',
  },
  band: {
    signal: COMPOSITE,
    how: 'A steep low-pass filter with 63 coefficients.',
    see: 'Use the frequency sweep: the finest lines turn grey. Below about 4 MHz the colour weakens, then the colour killer switches it off.',
  },
  echo: {
    signal: COMPOSITE,
    how: 'Adds a delayed and weakened copy of the signal, sync pulses and colour included. A long line on screen lasts 52 µs, so 1 µs of delay is about 2 % of its width.',
    see: 'A ghost to the right, or a dark one with negative strength. Its colours differ, because the delay turns the subcarrier phase.',
  },
  carrier: {
    signal: COMPOSITE,
    how: 'Adds a steady sine wave of the chosen frequency.',
    see: 'Slanted or moving stripes, finer at higher frequencies. Near the subcarrier they turn into colour. The spectrum shows a single needle.',
  },
  hum: {
    signal: COMPOSITE,
    how: 'Adds a sine wave of 50 or 60 Hz, one or almost one period per field.',
    see: 'A broad dark and a bright bar, standing still or rolling slowly. The black-level clamp removes most of it.',
  },
  phase: {
    signal: 'Colour subcarrier inside the composite video',
    how: 'Filters out the band around the subcarrier and turns its phase, but only during the picture, not during the burst. The extra error grows with brightness, as in a poor amplifier.',
    see: 'On the vectorscope the whole star turns in NTSC. In simple PAL each point splits in two, with a delay line it moves inwards.',
  },
  level: {
    signal: COMPOSITE,
    how: 'Multiplies the whole signal, sync pulses included. Noise is added later and stays as strong.',
    see: 'The picture gets darker or lighter. With automatic gain of the video input it hardly changes, but noise grows. The gain is shown next to the buttons.',
  },
  clip: {
    signal: 'Composite video: its lowest part, the sync pulses',
    how: 'Cuts everything below the chosen depth. The decoder then has less to hold on to. The brightness of the picture stays, because black is measured after the pulse.',
    see: 'Alone little happens. Together with noise, lines tear and the picture rolls. Watch the pulses with the line probe. With automatic gain of the video input, the picture gets too bright.',
  },
  jitter: {
    signal: 'Composite video: the position of each line in time',
    how: 'Shifts every line by a random amount and calculates the values in between. The subcarrier moves along: a quarter of its cycle is only 56 ns in PAL.',
    see: 'Ragged vertical edges and unsteady colours.',
  },
  random: {
    signal: 'All random numbers',
    how: 'Noise, dropouts and movement are calculated from this number, the frame and the position, not drawn by chance.',
    see: 'Pause and change one setting: only its effect changes, the noise stays the same.',
  },
  channel: {
    signal: RADIO,
    how: 'Vision modulates the strength of its carrier: sync is strongest, white weakest. Sound changes the frequency of a second carrier. Noise is added at the antenna. The set filters the channel, measures the carrier and takes the sound from the beat between both carriers.',
    see: 'With a weakening signal the picture gets snow little by little, while the sound stays clean for long and then breaks up quickly. The spectrum at the antenna shows all carriers.',
  },
  airSound: {
    signal: 'Sound carriers, 5.5 to 6.7 MHz (PAL) or 4.5 MHz (NTSC) above the vision carrier',
    how: 'PAL (A2): the first carrier has the sum of both sides, a second one 242 kHz away and 7 dB weaker has the right side and a pilot tone at 54.7 kHz. NTSC (BTSC): above the sum up to 15 kHz, the same carrier has a pilot at 15.7 kHz and the compressed difference around 31.5 kHz. The set measures the pilot and the noise and decides between stereo and mono.',
    see: 'The spectrum at the antenna shows the second PAL carrier. Lower the signal: hiss, then back to mono. Reflections and wrong tuning hit both carriers differently. NTSC separates the sides less well.',
  },
  radioEcho: {
    signal: `${RADIO}`,
    how: 'Adds a delayed copy before the detector, so its carrier can add to the main one or work against it. Flutter turns that phase steadily, as when a plane passes.',
    see: 'Bright, dark or smeared ghosts depending on phase, pulsing contrast with flutter.',
  },
  tuning: {
    signal: `${RADIO}, through the filter of the set`,
    how: 'Shifts the filter of the set against the channel. The vision carrier then no longer sits in the middle of the filter’s slope, and the sound carrier moves into or out of the band.',
    see: 'Too low: a fine pattern and sound in the picture. Too high: soft picture, no colour, noisy sound.',
  },
  detector: {
    signal: 'Vision carrier after the filter of the set',
    how: 'Envelope takes the length of the complex signal. Synchronous multiplies it with the recovered carrier. The filter passes only one sideband of high frequencies, which envelope detection distorts.',
    see: 'Strong colours change in brightness with the envelope detector. Compare the colour bars.',
  },
  separation: {
    signal: 'Received composite video',
    how: 'Both signals share the same band. The notch removes about 0.8 MHz on either side of the subcarrier from brightness. The comb subtracts lines on which the subcarrier is inverted, one apart in NTSC and two in PAL.',
    see: 'The rings pattern: false colour with the notch, much less with the comb. The comb leaves dots along horizontal colour edges.',
  },
  pal: {
    signal: 'Decoded colour difference signals',
    how: 'PAL inverts V on every other line, so a phase error turns the hue in opposite directions. The delay line averages two lines and the errors cancel.',
    see: 'Set a phase error of 30° and switch to Simple: horizontal stripes of two hues, the Hanover bars.',
  },
  tint: {
    signal: 'Colour reference of the decoder',
    how: 'Turns the reference phase against the burst.',
    see: 'The star on the vectorscope turns as a whole.',
  },
  agc: {
    signal: 'Vision carrier behind the tuner',
    how: 'Both systems send the sync pulses with the strongest carrier. The set measures it there and keeps it constant. Cut pulses lower it only slightly, so the picture gets a little brighter at most.',
    see: 'Detune the station or add a reflection with and without it.',
  },
  inputGain: {
    signal: 'Received composite video',
    how: 'Compares the depth of the sync pulses with the back porch, averaged over the frame, and scales the signal to its nominal depth.',
    see: 'Change the signal level with and without it. Sync clipping fools it.',
  },
  clamp: {
    signal: 'Back porch: the short pause after each sync pulse',
    how: 'Measures the level there and takes it as black for the line, averaged over neighbouring lines.',
    see: 'Mains hum appears when it is off.',
  },
  killer: {
    signal: 'Colour burst: ten cycles of subcarrier before each line',
    how: 'Averages the burst over the frame. Below 15 % of its nominal strength colour is switched off.',
    see: 'Lower the bandwidth to 3 MHz and switch it off: coloured noise appears.',
  },
  hold: {
    signal: 'Sync pulses and colour burst',
    how: 'The decoder finds the sync pulse in every line and follows it with some inertia, like the oscillator of a real set. The burst phase is averaged the same way. If the vertical pulses are not recognised, the picture rolls.',
    see: 'A small flywheel follows a wobbling tape and keeps it straight, but tears in noise. A large one does the opposite.',
  },
  area: {
    signal: 'Decoded picture',
    how: 'The beam also scans the pauses between lines and fields. Full signal draws them too.',
    see: 'On the left the sync pulse and the coloured burst, at the top the vertical pulses.',
  },
  scan: {
    signal: 'Light on the screen',
    how: 'Draws each line as a stripe with a soft edge, wider where it is bright, in linear light. Interlaced puts the lines of the second field between those of the first.',
    see: 'Best in full screen. There should be at least three screen pixels per line of a field; a 4K screen has seven.',
  },
  beam: {
    signal: 'Light on the screen, one refresh at a time',
    how: 'Every field is drawn once and then lit up in steps: four on a 240 Hz screen with 60 fields. A place shines at full strength from the moment the beam hits it, and longer the brighter it is, so the light over a whole field is right. Real phosphor flashes far brighter and fades within a millisecond, which a screen cannot do.',
    see: 'Move your eyes along with something that moves: it stays sharp instead of smearing. A shorter light time makes it sharper, darker and more flickering. With a sharp edge every line gets the same flash, so an LCD shows no dark bands. A soft edge hides the joints in fast motion, but only a very fast screen such as an OLED adds up its light evenly. An ordinary camera sees dark bands, as with a real tube.',
  },
  mask: {
    signal: 'Light on the screen',
    how: 'Three beams hit three phosphors through a mask: stripes with a wire grille (as in the Trinitron), slots in most later sets, or dots in early sets and monitors. The mask is fixed to the glass, the picture moves behind it.',
    see: 'A white area up close consists of red, green and blue only. Fewer groups are a small or cheap tube.',
  },
  glow: {
    signal: 'Light on the screen',
    how: 'Part of the light is reflected inside the front glass and leaves it nearby. This is a wide blur of the picture, added after the mask.',
    see: 'Titles on black, or the white parts of the circle card.',
  },
  glass: {
    signal: 'Light on the screen',
    how: 'The place on a curved surface is calculated for every pixel, for the mask and the picture. Around the picture follow the rim of the glass, which guides a little light outwards, and a sloping frame that mirrors the picture dimly.',
    see: 'The edges of the picture bulge. This is the shape of the tube and no fault of the deflection.',
  },
  geometry: {
    signal: 'Currents in the deflection coils',
    how: 'For every pixel, the errors are taken back to find the part of the picture whose light lands there. Pincushion comes from the flat screen: the beam has a longer way to the corners. Uneven width comes from losses in the coil.',
    see: 'The PM5544 circle: circles turn into eggs, squares at the edges get other sizes. With Like a TV, some errors hide behind the frame.',
  },
  breathing: {
    signal: 'High voltage of the tube, about 25 kV',
    how: 'Bright pictures need more beam current, and a weak supply drops. Slower electrons are deflected further. The effect is computed for every field, from the whole picture and from the brightness around each line.',
    see: 'Cuts between dark and bright scenes, and the sides next to a bright title.',
  },
  convergence: {
    signal: 'The three electron beams',
    how: 'Red and blue are moved to opposite sides of green, further towards the corners.',
    see: 'White lines on black in the middle of the circle card split into colours.',
  },
};

export interface ChainStage {
  name: string;
  text: string;
  /** The signal that leaves the stage. */
  output: string;
  probe?: string;
}

export const CHAIN: readonly ChainStage[] = [
  { name: 'Source', text: 'Video, photo or test pattern, cut into fields', output: 'Red, green, blue' },
  { name: 'Encoder', text: 'Brightness, colour on a subcarrier, sync pulses and burst', output: 'Composite video, one voltage', probe: 'after the encoder' },
  { name: 'VHS', text: 'Brightness as FM, colour below it, worn tape, uneven motion', output: 'Composite video from the tape', probe: 'after the tape' },
  { name: 'Impairments', text: 'Faults of cables and amplifiers', output: 'Damaged composite video', probe: 'after the impairments' },
  { name: 'TV channel', text: 'Vision and sound carrier, reflection, noise, tuner, detector', output: 'Composite video and sound from the tuner', probe: 'at the antenna, after the tuner' },
  { name: 'Decoder', text: 'Finds sync, level and colour reference in what arrived', output: 'Brightness and colour difference', probe: 'after the decoder' },
  { name: 'Display', text: 'Visible area and scanlines', output: 'Your screen' },
];
