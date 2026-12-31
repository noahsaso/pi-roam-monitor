# Changelog

## [Unreleased]

### Fixed

- Starting a monitor no longer fails with "no watch … here" while the monitor runs. An agent that believed it could start a
  second one.

## [0.4.0]

### Added

- **The box folds into a thin chip**, drawn as the subagents' one, with the first active monitor's name and how many more run: a press on its head
  folds it, a press on the chip brings it back. The choice is kept on each device. On a phone the box starts folded.

### Changed

- The box is about half as high on a phone and in a narrow pane: lower lines, the names with more room, the details over
  its whole width.

## [0.3.0]

### Added

- **Subagents get the monitor tools, and their monitors wake them**, not the main conversation: a thread of a project waits
  for its own pull request, also idle and over a restart. The wake-up tells it that its answer isn't reported, and how to
  tell the main agent.
- The main agent sees every monitor of the session with the subagent it wakes, and may stop it: that subagent is told. A
  subagent sees and stops its own.
- A subagent that is archived ends its monitors, and the main agent is told.
- The box names the subagent a monitor wakes, and opens it from the details. A subagent's own conversation has a box with
  its own monitors.

### Changed

- The limit of 10 running monitors counts for each conversation; a session runs at most 40.

Monitors started with 0.1.0 and 0.2.0 go on and wake the main conversation. The stored data moves to a new version: older
versions can't read it afterwards.

## [0.2.0]

### Added

- **Monitors without a time limit**: `hours: 0`. The defaults stay: 24 hours, 7 days for a pull request.
- **`restart`** for `follow`: a command that is lost (its machine restarted, something killed it) is started again, and
  the agent told. One that keeps getting lost right after its start is given up.
- The agent is told when a followed command printed more than is kept while Pi was down.

### Fixed

- A monitor no longer ends when Pi can't tell for a moment whether the agents may use its machine.

Monitors started with 0.1.0 go on. The stored data moves to a new version: 0.1.0 can't read it afterwards.

## [0.1.0]

### Added

- **Monitors**: an agent watches something in the background and is woken when it happens. `follow` runs a command and
  wakes at its output lines and its exit, `check` runs one again and again and wakes when its output changes, `pr` watches
  a GitHub pull request until it is merged or closed. `list`, `read` and `stop` manage them.
- `match` and `until` pick the lines that wake the agent and the one that ends the monitor; every monitor has a time limit.
- **A box above the message field** lists the session's active monitors. Each opens to its status, command and live log,
  with Stop.
- Monitors go on over a restart of Pi and an update of the plugin, and tell what happened meanwhile once.
- **Monitor tools** in Settings: a switch per tool.
