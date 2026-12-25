# CLAUDE.md

You are building **Strata**, an open-source workspace for live collaborative software design, mirrored cloud files, and in-app multi-agent execution.

## Read First
1. `SPEC.md` for architecture, one-click OAuth onboarding, connectors, two-way Drive/SharePoint mirroring, multi-media Canvas and API design.
2. `TASKS.md` for strict phased execution order (Phase 0 Pre-Flight -> Phase 1 Complete App -> Phase 2 Launch Video).
3. `LAUNCH_VIDEO.md` (read and execute ONLY after Phase 1 is 100% built, tested and committed).
4. `CONTEXT.md`, `CHANGELOG.md` and `FEATURES.md` for the current state. Update all three with every change or new feature: context for the big picture, a changelog entry (planned work under Planned), and feature details.

## Strict UI & Copy Rules
- Keep the exact minimal graphite visual aesthetic in `src/` intact (dark mode default, light mode toggle).
- Follow the [unslop](https://github.com/heydamir/unslop) checklist (CC BY 4.0, Damir Sokolovsky):
  - One neutral graphite ramp, three text roles, solid `#7c66dc` purple only on the logo mark and small selection indicators, off-white primary buttons in dark mode.
  - Zero hue gradients, zero glows, zero rainbow status pills, zero emoji, zero uppercase tracked headers.
  - Sentence case everywhere, 4px spacing grid, `tabular-nums` on figures.
  - **Zero em dashes** anywhere in UI copy or seed data, zero exclamation marks and zero meta commentary.
- Keep module names exactly as designed: `Canvas`, `Agents`, `Context`, `Blueprints`, `Tasks`, `Files` and `Feedback`.
- Keep `Board` (Trello-style Kanban) as the default view in `Tasks`.
- Keep `vendor/floorplan` (MIT, Hayden Smith) integrated inside `Blueprints` with its fast Ask bar and `#tour=0&ask=host` wired to Strata's Agent chat.
