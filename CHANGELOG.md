# Changelog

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
