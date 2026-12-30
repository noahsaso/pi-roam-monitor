# Changelog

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
