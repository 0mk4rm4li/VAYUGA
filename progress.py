"""Shared lab progress: which of the challenges are solved, the per-challenge
flag fragments, the one combined flag the player submits, and the walkthrough
unlock.

Progress is global and in-memory, so the dashboard and the big screen share a
single tally: a challenge solved from a terminal counts on the dashboard and the
other way round. Everything here resets when the process (or the Docker
container) restarts, and the fragments are generated fresh with each start, so
the flags are new on every spin and cannot be memorised between runs.

The master key is read from the environment (ROTOR_MASTER_KEY) and is never
written to the repository. Set it privately to keep a permanent way into the
walkthrough; leave it unset and only the earned combined flag unlocks it.
"""

import os
import secrets
import threading

_lock = threading.RLock()
_order = []            # scenario ids, in a stable display order
_parts = {}            # scenario_id -> flag fragment (generated every run)
_solved = set()        # scenario ids solved this run
_unlocked = False      # has the walkthrough been unlocked this run
_hidden = set()        # challenges whose fragment is revealed out-of-band (in the
                       # video feed), never shown on the dashboard

_PLACEHOLDER = "\u2588\u2588\u2588\u2588\u2588\u2588"   # mask for a hidden fragment


def init(scenario_ids):
    """Start a fresh run: new random fragments, nothing solved, locked."""
    global _order, _parts, _solved, _unlocked, _hidden
    with _lock:
        _order = list(scenario_ids)
        _parts = {sid: secrets.token_hex(3) for sid in _order}
        _solved = set()
        _unlocked = False
        _hidden = set()


def set_hidden(scenario_id, hidden=True):
    """Mark (or unmark) a challenge whose fragment must be read from its video
    feed rather than shown on the dashboard. The fragment still counts toward the
    combined flag; it is just never displayed."""
    with _lock:
        if scenario_id in _parts:
            if hidden:
                _hidden.add(scenario_id)
            else:
                _hidden.discard(scenario_id)


def is_hidden(scenario_id):
    with _lock:
        return scenario_id in _hidden


def hidden_ids():
    with _lock:
        return [sid for sid in _order if sid in _hidden]


def fragment(scenario_id):
    """The raw fragment regardless of solved/hidden state -- for burning into the
    video feed and for building the masked combined flag. Not for the dashboard."""
    with _lock:
        return _parts.get(scenario_id)


def record(scenario_id):
    """Mark a challenge solved. Safe to call repeatedly and from any screen."""
    with _lock:
        if scenario_id in _parts:
            _solved.add(scenario_id)


def part(scenario_id):
    """The flag fragment for a solved challenge, or None if not solved yet."""
    with _lock:
        return _parts.get(scenario_id) if scenario_id in _solved else None


def solved_ids():
    with _lock:
        return [sid for sid in _order if sid in _solved]


def all_solved():
    with _lock:
        return bool(_parts) and _solved >= set(_parts)


def combined_flag():
    """The single flag the player assembles and submits: the fragments joined in
    order. New every run because the fragments are random. This is the real flag
    (used server-side to validate a submission); never send it to the client when
    any fragment is hidden -- use masked_combined_flag for display."""
    with _lock:
        return "RR{" + "-".join(_parts[sid] for sid in _order) + "}"


def masked_combined_flag():
    """The combined flag for display, with hidden fragments blanked out. The
    player fills the blanks in from the video feed, then submits the full flag."""
    with _lock:
        return "RR{" + "-".join(
            _PLACEHOLDER if sid in _hidden else _parts[sid] for sid in _order) + "}"


def master_key():
    key = os.environ.get("ROTOR_MASTER_KEY", "").strip()
    return key or None


def try_unlock(submitted):
    """Unlock the walkthrough with the combined flag (once all are solved) or
    the private master key. Returns (ok, via) with via 'master', 'flag' or ''."""
    global _unlocked
    submitted = (submitted or "").strip()
    if not submitted:
        return False, ""
    sub = submitted.encode("utf-8", "ignore")   # bytes compare tolerates any input
    with _lock:
        mk = master_key()
        if mk and secrets.compare_digest(sub, mk.encode("utf-8", "ignore")):
            _unlocked = True
            return True, "master"
        if all_solved() and secrets.compare_digest(sub, combined_flag().encode("utf-8", "ignore")):
            _unlocked = True
            return True, "flag"
        return False, ""


def unlocked():
    with _lock:
        return _unlocked
