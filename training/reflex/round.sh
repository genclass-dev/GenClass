#!/bin/zsh
# One round of Reflex, unattended: data, caches, columns, teachers, students, folds, gate, export, parity.
#
#   round.sh <work dir> [step ...]       every step, or only those named
#
# What the round is made of stands in <work dir>/round.conf (written with the defaults the first time; read it before the
# round). Each step leaves <work dir>/done/<step>; a round that was stopped goes on where it was, the generators within
# their part files. To do a step again: move its mark (and those after it) away. Times go to <work dir>/times.txt, the output
# to <work dir>/log/<step>.txt. One training at a time on the GPU. Nothing here looks at the exam rows: that is
# `round.sh <work dir> exam`, once, at the end, and never part of the round. The data of a round has no exam rows of its own
# (--test-keep 0): EXAM=<cache.npz> names a cache made of fresh ones (gen.js --split test, cache.py).
set -e; setopt pipefail nonomatch
H=${0:A:h}; ROOT=${H:h:h}; W=${1:?work dir}; mkdir -p $W/done $W/log $W/data $W/ck; W=${W:A}; shift
if [ ! -f $W/round.conf ]; then cat > $W/round.conf <<'C'
VERSION=1.1.0
PY=${PYTHON:-python3}          # with numpy and torch; the real apps need PLAYWRIGHT_BROWSERS_PATH where the browser is not in its usual place
WORKERS=6                      # generator processes
# Data of this round, one line each: name | sim or real | gold (measured outcomes) or names (whole visits, names only) | arguments.
# `sim` counts rows, `real` visits. A name is a directory under data/; change the seed and the name together. The simulator's
# seeds from 1,000,000,000 on are the apps with a page (streams, changes shown before they are saved); below, the others,
# where --extra is the share of the visits with records, bookings and logins. A new kind of moment needs about 1,500 rows
# with outcomes from 50 apps to be learned next to the old ones (rehearse.py).
DATA=(
  "s1|sim|gold|--rows 15000 --seed 500000000 --futures 3 --short --extra .25"
  "s2|sim|gold|--rows 8000 --seed 510000000 --futures 3 --extra .5"
  "s3|sim|gold|--rows 5000 --seed 520000000 --futures 5 --triggers failure --short --extra .5"
  "s4|sim|gold|--rows 3000 --seed 530000000 --futures 3 --repeats --short --extra .25"
  "s5|sim|names|--rows 120000 --seed 540000000 --unlabeled --short --extra .25"
  "s6|sim|gold|--rows 8000 --seed 550000000 --futures 3 --triggers delivery --short --extra .25"
  "p1|sim|gold|--rows 25000 --seed 1500000000 --futures 3 --short"
  "p2|sim|gold|--rows 5000 --seed 1600000000 --futures 5 --triggers failure --short"
  "p3|sim|names|--rows 60000 --seed 1700000000 --unlabeled --short"
  "r1|real|gold|--trajectories 4000 --seed 30000000 --futures 3 --unlabeled 40"
  "r2|real|gold|--trajectories 1000 --seed 31000000 --futures 5 --adaptive false --triggers failure --unlabeled 0"
)
# Rows of earlier rounds: directories with parts/, and what of them no longer holds (cache.py --skip, --unname)
OLD_GOLD=(); OLD_NAMES=(); OLD_SKIP=(); OLD_UNNAME=()
OLD_CACHE=()                   # or caches that are made already
COLUMNS=0                      # so many of the old numbers go (select_cols.py). 80 lose no kind of name and 45 KB, and 1 to 2 of 100 repairs (README)
KEEP=""                        # numbers that stay whatever their cost, comma-separated
TEXT=""                        # answers of the text model for old rows (.npz: ids, pairs, T, TD), for the teachers only
TEACHERS=3 STUDENTS=2          # the first student ships, the second says how much a seed is worth
FOLD_TEACHERS=2
SHARE="--real .1 --real-names .3"   # of real apps: decisions, names
REAL_NAMES_GATE=.5             # their share of the evidence for the thresholds of the names
OUT=""                         # weights.ts to write; empty: <work dir>/weights.ts only
C
echo "wrote $W/round.conf: read it, then start again"; exit 0; fi
source $W/round.conf; PLAN=(data cache columns teachers students folds gate compare export parity); STEPS=(${@:-$PLAN}); cd $H
caches() { local c; D=(); for c in $W/new.npz $W/old.npz $OLD_CACHE; do [ ! -f $c ] || D+=$c; done; D=${(j:,:)D}; }
note() { print -r -- "$(date '+%F %T')  $1" | tee -a $W/times.txt; }
train() { local o=$1; shift; [ -f $o ] || { $PY train.py $D $o.part.pt $=SHARE "$@"; [ -f $o.part.pt.oof.npz ] && mv $o.part.pt.oof.npz $o.oof.npz; mv $o.part.pt $o; }; }  # a file with its real name is a finished one
soft() { [ -f $1 ] || { $PY soft.py $D $1.part.npz $2; mv $1.part.npz $1; }; }
text=(); [ -n "$TEXT" ] && text=(--soft $TEXT --tce 1 --tw .3)
fold() {  # <prefix> [arguments]: five times the whole recipe without a fifth of the apps
  local p=$1 k i t; shift
  for k in 0 1 2 3 4; do [ -f $W/ck/$p$k.pt ] && continue; t=(); for ((i = 0; i < FOLD_TEACHERS; i++)); do train $W/ck/$p${k}t$i.pt --size teacher --seed $i --fold $k/5 $text "$@"; t+=$W/ck/$p${k}t$i.pt; done
    soft $W/ck/$p${k}s.npz ${(j:,:)t}; train $W/ck/$p$k.pt --size student --fold $k/5 --soft $W/ck/$p${k}s.npz "$@"; mkdir -p $W/spent; mv $W/ck/$p${k}s.npz $W/spent/; done; }
drop() { [ -s $W/drop.json ] && print -r -- --drop-cols $W/drop.json || true; }

do_data() {  # both generators run from a copy of what this checkout is now: edits during the round do not reach it
  local l n k g a t ad R=$W/gen/realapps; if [ ! -f $W/gen/ready ]; then mkdir -p $W/gen/sim $R
    (cd $ROOT/sim && npm run build && npm run build:runtime-core) | tail -2; cp -R $ROOT/sim/dist $W/gen/sim/; cp -R $ROOT/packages/runtime/dist $W/gen/runtime; echo '{"type":"module"}' > $W/gen/package.json
    if [[ "$DATA" == *"|real|"* ]]; then (cd $ROOT/realapps && node build.mjs) | tail -1; cp -R $ROOT/realapps/dist $R/; [ -e $R/node_modules ] || ln -s $ROOT/realapps/node_modules $R/node_modules; fi; git -C $ROOT rev-parse HEAD > $W/gen/ready 2>/dev/null; fi
  for l in $DATA; do IFS='|' read -r n k g a <<< "$l"; [ -f $W/data/$n/finished ] && continue; t=$SECONDS
    # five futures (failures): all of them, also where it made no difference in the first what was done
    if [ $k = sim ]; then ad=1; [[ $a != *"--futures 5"* ]] || ad=0; SIM_ADAPTIVE=$ad GENCLASS_RUNTIME=$W/gen/runtime/index.js nice node $W/gen/sim/dist/gen.js --out $W/data/$n --workers $WORKERS --parts --no-ask --test-keep 0 $=a
    else nice node $R/dist/harness/gen.js --out $W/data/$n --workers $WORKERS --parts 10 --no-ask --split train $=a; fi
    # a generator without a browser makes nothing and still ends well
    [ -n "$(find $W/data/$n -name '*.jsonl' -size +0 | head -1)" ] || { echo "$n: no rows at all, see above"; return 1; }
    touch $W/data/$n/finished; note "  data $n: $((SECONDS - t)) s"; done; }
do_cache() {
  local l n k g a gold=() names=(); for l in $DATA; do IFS='|' read -r n k g a <<< "$l"; [ $g = gold ] && gold+=$W/data/$n || names+=$W/data/$n; [ -d $W/data/$n/unlabeled/parts ] && names+=$W/data/$n/unlabeled; done
  (( ${#gold} )) && $PY cache.py $W/new.npz --gold $gold --names $names --jobs 4
  if (( ${#OLD_GOLD} )); then $PY cache.py $W/old.npz --gold $OLD_GOLD --names $OLD_NAMES --skip $OLD_SKIP --unname $OLD_UNNAME --jobs 4; fi; }
do_columns() { if (( COLUMNS )); then fold a; $PY select_cols.py $D $W/drop.json "$W/ck/a{k}.pt" --n $COLUMNS --keep "$KEEP"; fi; }
do_teachers() { local i; for ((i = 0; i < TEACHERS; i++)); do train $W/ck/t$i.pt --size teacher --seed $i $text $(drop); done; }
do_students() { local i; soft $W/ck/s.npz ${(j:,:)$(print -l $W/ck/t<->.pt)}; for ((i = 0; i < STUDENTS; i++)); do train $W/ck/s$i.pt --size student --seed $i --soft $W/ck/s.npz $(drop); done; }
do_folds() { fold f $(drop); }
do_gate() { $PY calibrate.py $D $W/gate.json --real-names $REAL_NAMES_GATE --oof "$W/ck/f?.pt.oof.npz"; }
do_compare() {  # A: all numbers, B: without those that went
  if [ -f $W/ck/a4.pt.oof.npz ]; then $PY versus.py $D "$W/ck/a?.pt.oof.npz" "$W/ck/f?.pt.oof.npz"; else echo "nothing to compare with: all numbers were kept"; fi; }
do_export() { $PY export.py $W/ck/s0.pt $W/gate.json $VERSION $W/weights.ts; [ -z "$OUT" ] || cp $W/weights.ts $OUT; }
do_parity() { $PY parity.py $D $W/ck/s0.pt $W/parity.json 400; node parity.mjs $W/weights.ts $W/parity.json; }
do_exam() { echo "The exam: rows whose apps nobody trained or tuned on. Once."; $PY versus.py ${EXAM:-$D} ${BEFORE:?BEFORE=<ckpt.pt>:<gate.json> of the last version} $W/ck/s0.pt:$W/gate.json --exam; }

for s in $STEPS; do
  [ -f $W/done/$s ] && { echo "$s: done before"; continue; }
  t=$SECONDS; note "$s"; caches; set +e; ( set -e; do_$s ) 2>&1 | tee $W/log/$s.txt; ok=$pipestatus[1]; set -e
  (( ok == 0 )) || { note "$s: stopped after $((SECONDS - t)) s, see $W/log/$s.txt"; exit 1; }
  touch $W/done/$s; note "$s: $((SECONDS - t)) s"
done
