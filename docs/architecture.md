# Domain / Types / UI Slice Architecture

`gm-unreal-lint` enforces clean separation between shared contracts (`Types`), domain logic (`Domain`), and user interface (`Ui`):

| Slice Role | Folder Patterns | Allowed Dependencies |
|---|---|---|
| `types` | `Types`, `*Types`, `Core`, `Config` | `types` only (zero UI or gameplay implementation includes) |
| `domain` | Any domain folder (e.g. `Abilities`, `Board`, `Cards`, `Combat`) | `types`, `domain` (never `ui`) |
| `ui` | `Ui`, `*Ui`, `Menu`, `Hud`, `Widgets` | `types`, `domain`, `ui` |

Customize `sliceRules` in `gm-lint.json` to add extra roles (such as `editor`, `audio`, or `net`) for your studio.
