# Speed profiles and braking curves (`src/railway/speed-profile`)

Railway > Speed Profile… (`data-action="railwayRoute:speedProfile"` -> bus event `railway-route-request`
"speedProfile", handled in `install-railway-routes.ts`) opens a lazy dialog (`speed-profile-dialog.ts` + its
chunk: profile, braking, chart, CSS, ~15 kB) for the selected route(s), a chain of consecutive routes, or two
selected signals. Only the rules' few formulas (`braking-core.ts`) and the two rule definitions are in the main
chunk.

> **The braking model is simplified and NOT a certified implementation of UNISIG SUBSET-026 §3.13**
> (braking curves). Use it for design plausibility checks (overlap vs release speed, indication point vs block
> layout), never as evidence for a safety case. The dialog, the AI tool result and the rule help say so.

## Profile (`profile.ts`, pure)

- **Path**: per route the topology path with its stored sections (like Railway > Update Route Paths; else the
  first path + warning); routes must be consecutive. Two signals: the first path between them (either order).
  Metres from the first entry signal (track `length` / km scale; else drawing units = metres, `approximate`).
- **EoA** = exit signal of the last route. **SvL** = end of the overlap walked by `interlocking.ts walkOverlap`
  (stored `rdOverlap` of the last route, else the first section beyond the exit signal); no overlap -> SvL = EoA
  (warning). The danger point is not modelled separately (SvL = end of overlap = danger point).
- **SSP**: `rdSpeedLimit` / `rdVmax` (km/h) of the points leg, else the section, else the track
  (`etcs-recompute.ts pieceSpeed`, as packet 27). **Gradient**: `rdGradient` (section, else track; `km:value`
  steps; `pieceGradient`), sign flipped for travel against the nominal direction (+ = uphill in travel).
- **ETCS data**: packets 27 / 21 of balise groups on the path whose Q_DIR applies to the travel (group
  orientation + Q_DIR; 2 = both) replace the drawing values from the group's location reference over their
  D_STATIC / D_GRADIENT steps up to `"end"` (later groups win; source `etcs`).
- **Markers**: signals reading for the travel (type in brackets unless main), balise groups, points junctions,
  EoA, SvL; km where the section / track has km start/end (`kmAt`).
- **Warnings** (approximate data): no metres, metres without speed limit (the train's max speed is used),
  metres without gradient (level), no overlap.

## Braking model (`braking.ts`, `braking-core.ts`)

- **Train parameters** (`TrainParams`): V max, deceleration model `decel` (constant A_brake, m/s²) or `lambda`
  (brake percentage λ: A = 0.0075·λ + 0.076 m/s², × 1 / 0.93 / 0.86 / 0.8 up to 100 / 140 / 200 / above km/h —
  an illustrative table, not the SUBSET-026 conversion model), service brake = ratio × emergency, T_traction,
  T_be, T_bs, T_driver, V_release, gradient correction on/off. Presets: **ETCS default (illustrative)**
  (160 km/h, 0.7 m/s², 1.5 / 3 / 3 / 4 s, 15 km/h), **Passenger** (λ 150 %), **Freight** (λ 65 %, 100 km/h,
  T_be 6 s, T_bs 8 s). None of them are project / national values.
- **Per diagram**: root attribute `rdTrainParams` (JSON, like `rdRuleSettings`, `project-settings.ts`
  `setRootAttribute`), written by "Save train in diagram" (one undoable edit), read when the dialog opens (else the
  ETCS default) and by the AI tool.
- **Physics**: deceleration a(v) + g·gradient/1000 under the train's front (no train-length or rotating-mass
  correction); backward integration from each target (0.5–5 m steps); a ≤ 0.01 m/s² on a steep downhill =
  warning "brakes do not hold".
- **Targets**: every MRSP decrease (MRSP = min(SSP, V max); emergency curve to the lower speed), the EoA
  (service brake, v = 0), the SvL (emergency brake, v = 0).
- **Curves** (each a shift of the target's braking curve by v·T, i.e. reaction / build-up at constant speed):
  EBD (to SvL), EBI = EBD − v·(T_traction + T_be), SBD (to EoA), SBI = min(EBI − v·T_bs, SBD − v·T_bs),
  warning = SBI − v·2 s, permitted = SBI − v·T_driver, indication = permitted − v·T_indication with
  T_indication = max(0.8·T_bs, 5 s) + T_driver. Envelopes over all targets, capped by MRSP (+ the ETCS default
  margins dV_ebi 7.5–15, dV_sbi 5.5–10, dV_warning 4–5 km/h between 110 and 210 km/h). The release speed is a floor
  of the EoA / SvL curves up to the EoA (only when the SvL lies beyond it). Beyond the EoA only EBD / EBI (to the
  SvL) are drawn.
- **Key points**: line speed at the start, where the indication / permitted / SBI / EBI curves reach it, EB
  stopping distance from line speed, release speed, the highest release speed whose EBI to the SvL is not before
  the EoA (`maxReleaseKmh`), the overlap the release speed needs.
- **Warnings** (`analysis.ts`): indication point for the EoA (at the line speed at the previous signal = entry of
  the last route) lies before that signal; overlap shorter than the release speed needs (or no overlap with a
  release speed); a train at line speed at the start cannot stop before the SvL (EB distance > path to SvL); brakes
  do not hold on a downhill.
- **Not modelled**: train length (MRSP increases are applied at the front), acceleration during the reaction
  time, brake build-up shape, speed / distance confidence intervals, gradient under the whole train, national
  values, guidance curve, MA sections / timers, TSRs, mode profiles.

## Dialog (`speed-profile-dialog.ts`, `speed-chart.ts`, `speed-profile.css`)

`openModal` on the route-dialog classes, `data-testid="speed-profile-dialog"`, `data-state` ready|error,
`data-indication-m`, `data-ebi-m`, `data-warnings`. Rows: routes (datalist of chains) or from / to signals;
train preset (`.rd-sp-preset`), model, the parameters (`[data-param=…]`), gradient correction, "Save train in
diagram"; the note on the model; the SVG chart (`svg.rd-sp-chart`: SSP steps `line.rd-sp-ssp-step[data-value]`
(packet values `.rd-sp-ssp-etcs`), train max dashed, curves `path[data-curve=ebd|ebi|sbd|sbi|permitted|
indication]`, gradient bars `.rd-sp-gradient rect[data-value]`, markers `g.rd-sp-marker[data-kind][data-id]
[data-m]`, metre axis + km labels, legend); warnings `.rd-sp-warning[data-kind]`; key points table. Any change
recomputes. Colours are theme tokens (`--rd-danger` EBI/EBD, `--rd-warning` SBI/SBD, `--rd-success` permitted,
`--rd-info` indication, `--rd-text` SSP). Exports: **Export PNG** (2×, via an `<img>` of a blob URL; CSP img-src
blob:), **Export SVG** (computed styles inlined), **Profile CSV** (`table,from_m,to_m,km_from,km_to,value,unit,
source,label`; rows `ssp`, `gradient`, `marker`, `key`), **Curves CSV** (`s_m,km,<curve>_kmh…`, ~600 samples);
file names `<diagram>-speed-profile-<path>.*`. No print sheet (not needed so far).

## Rules (`rule-checks.ts`, rule settings; both **off by default**, [rules.md](rules.md))

- `overlap-braking` "Overlap too short for line speed": overlap metres (interlocking) ≥ v·reaction + v²/2a, v = the
  rule's speed or (0) the line speed at the exit signal (route's last section, else the exit signal's track);
  defaults 0 km/h, 0.7 m/s², 3 s; level track. No speed data / metres -> note.
- `indication-before-signal` "Indication point before the previous signal": route length (walk entry -> exit
  signal) ≥ v·(T_bs + T_driver + T_indication) + v²/2a, v = the rule's speed or (0) the highest limit of the
  route's sections; defaults 0.5 m/s², T_bs 3 s, T_driver 4 s.

## AI tool `get_speed_profile`

`{routes? | from, to, train?: {preset, …params}, curvePoints?}` (`src/ai/speed-profile-tool.ts`, read-only):
path, eoaM, svlM, overlap, ssp, gradient, markers (with km), the train used, keyPoints, warnings (analysis + data),
optional sampled curves; unknown ids -> error with the valid route / signal ids.

## Tests

`src/railway/speed-profile/__tests__/profile.test.ts` (limits, gradients, chain, reverse direction, between
signals, missing data, km, packets 27/21, CSV tables), `braking.test.ts` (closed-form distances flat / uphill /
downhill / reaction, λ table, EBI shift, curve order, MRSP decrease, release speed vs overlap, parameters,
warnings), `braking-rules.test.ts`, `src/ai/__tests__/speed-profile-tool.test.ts`, `tests/e2e/speed-profile.spec.ts`
and the theme-contrast audit ("Speed profile dialog", both themes).
