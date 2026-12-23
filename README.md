# Artificial Life

Artificial Life is an offline, deterministic civilization simulator that runs in the browser. Hundreds of agents forage, rest, fight, share, mate and form tribes on a procedurally generated island. Each agent acts on its own needs and genes through local rules, and natural selection shifts the gene pool over generations. You can step in at any time with food, terrain, disasters and new populations.

The app is online at <https://rahv-fb.github.io/AL/>, deployed from the `main` branch by `.github/workflows/pages.yml` (see [CI and deployment](#testing-and-verification)). If that page does not load, use the offline file: download [`release/artificial-life.html`](release/artificial-life.html) and open it in any modern browser. It is one self-contained file that needs no server, no install and no network access.

The app is written in TypeScript with Vite and Canvas 2D and has no runtime dependencies. It makes no network requests and sends no telemetry. The only things it keeps in `localStorage` are interface settings: the data layer and map toggles, which sections are folded, whether the side panel and pop-up notices are on, whether you dismissed the first-run hint, and the last experiment you ran. Your last eight worlds are kept in the browser's own database (IndexedDB) on your device, so that you can continue them (see [Undo, going back and continuing](#undo-going-back-and-continuing)).

[`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md) traces each requirement to the code, and [`docs/VERIFICATION.md`](docs/VERIFICATION.md) records measured results.

![Artificial Life screenshot](docs/screenshot.png)
<!-- regenerate with: npm run build && node scripts/browser-smoke.mjs -->

## Quick start

| Goal | Command |
| --- | --- |
| Run the app without building | Open `release/artificial-life.html` directly (`file://` works) |
| Install dependencies | `npm install` (Node 22, the version CI uses) |
| Dev server with hot reload | `npm run dev`, then open the printed URL |
| Typecheck | `npm run typecheck` |
| Run the test suite (several minutes, including the long-run and perf tests; the balance report runs only through `npm run balance`) | `npm test` |
| Production build (one file) | `npm run build`, which writes `dist/index.html` |
| Update the committed offline file | `npm run release` (builds, then copies `dist/index.html` to `release/artificial-life.html`) |
| Preview the production build | `npm run preview` |
| Simulation benchmark | `npm run bench` |
| Balance report (a per-day table for each preset) | `npm run balance` |
| Measure all experiments at the same time, as one table | `npm run measure` |
| Browser smoke test and screenshot | `npm run build && npm run smoke:browser` |
| Drive every UI control in a real browser | `npm run build && npm run audit:ui` |

## Controls

The app opens on a start screen. It lists the experiments, previews the island of the chosen one, paused, beside the list, and shows under the island what the experiment is about, what to watch for, and what happens by itself with random disasters on or off. On phones and in small windows the island is above or beside the list, and the details, with the seed, open under the chosen experiment. Type a seed (a whole number from 0 to 4294967295) or leave the box empty for the experiment's own seed, switch random disasters on or off (it starts at the experiment's own setting, and Restart and Replay keep your choice), then press Start. Start refuses a seed that is not valid instead of quietly using another one; the seed box in Settings works the same way. A run starts at 1× (30 ticks per second). When worlds you ran before are kept on this device, the start screen lists them under "Continue where you left off", with their day, creatures and age. The start screen can also load a saved world and show the keyboard shortcuts, and the Experiments button with the experiment name, at the top left, brings it back. A link ending in `#run` skips it and starts the experiment you ran last (Garden of Eden the first time), and `#run=<id>&seed=<n>` starts a given experiment and seed. If the link names an experiment this version does not have, or a seed that is not valid, a notice says what was used instead. Changing the link while the app is open starts that experiment and seed; the run it replaces is kept. Once another world is on screen, the link is dropped from the address, so a reload does not start it again.
The app opens on a start screen. It lists the experiments, shows the description of the selected one and what to watch for, and previews its world, paused, on the map behind the list. Type a seed (a whole number from 0 to 4294967295) or leave the box empty for the experiment's own seed, switch random disasters on or off (it starts at the experiment's own setting, and Restart and Replay keep your choice), then press Start. Start refuses a seed that is not valid instead of quietly using another one; the seed box in Settings works the same way. A run starts at 1× (30 ticks per second). When worlds you ran before are kept on this device, the start screen lists them under "Continue where you left off", with their day, creatures and age. The start screen can also load a saved world and show the keyboard shortcuts, and the Experiments button with the experiment name, at the top left, brings it back. A link ending in `#run` skips it and starts the experiment you ran last (Garden of Eden the first time), and `#run=<id>&seed=<n>` starts a given experiment and seed. A link made with "Copy a link to this run" in Settings also holds the settings the run began with and everything you did in it (`&log=…`, packed; the part after `#` never reaches a server). Whoever opens it is told what it will change before anything happens, can leave the changes out, and otherwise gets the same world from day 1 with the same changes at the same moments. If the link names an experiment this version does not have, or a seed that is not valid, a notice says what was used instead. Changing the link while the app is open starts that experiment and seed; the run it replaces is kept. Once another world is on screen, the link is dropped from the address, so a reload does not start it again.

Hover over a control to see what it does, or press `H` for Help: what the map shows, things to try and the list of controls.

Wording: the app calls the simulated individuals **creatures** and their groups **tribes**; this README keeps the technical word *agent* when it describes the model and the code. Two tribes are *on bad terms* when their members treat each other as enemies, and *at war* once a war has been declared.

Every link the app makes also names the version of the rules it was made under (`&rules=2`). When those differ from the rules of the app that opens it (a link without the number counts as version 1), a notice says that the rules have changed since and the world will go another way: before it starts when there are changes to repeat, otherwise as it starts.

### Keyboard

| Key | Action |
| --- | --- |
| `Space` | Pause or resume |
| `.` | Advance one tick (pauses first if the simulation is running) |
| `<` `>` | Slower or faster (¼× to 64×, then Max) |
| `1` to `9` | Choose a tool (see [Tools](#tools)) |
| `W` `A` `S` `D` or arrow keys | Move the map |
| `+` `-` | Zoom in or out, toward the selected creature or the nearest group of creatures |
| `0` | Show the whole map |
| `N`, `Shift`+`N` | Select the creature nearest the center of the map, then the next one out from there; `Shift`+`N` goes back. With a brush tool the creature also comes to the middle of the map, under the circle |
| `Enter` (Inspect) | Open the selected creature in the Creature tab and move keyboard focus there (selects the nearest creature if none is selected) |
| `Enter` (any other tool) | Use the tool in the middle of the map, where its circle shows; hold it to keep a brush painting, and move the map with the arrow keys meanwhile. One hold is one action for Undo |
| `Enter`, `Shift`+`Enter` (Heal or kill) | Heal or kill the selected creature, or the ringed one nearest the middle of the map |
| `F` | Follow the selected creature (press again to stop) |
| `[` `]` | Shrink or grow the brush |
| `O`, `Shift`+`O` | Next or previous data layer |
| `V`, `C`, `E` | Go to the Overview, Creature or Events tab of the side panel (opens the panel when it is hidden) |
| `T` | Go to the Tribe tab |
| `M` | Go to the map |
| `Esc` | One step back each time: close the open menu, the map key or Settings; from the tool panel or the side panel to the map; put the tool away; stop following and deselect the creature |
| `H` or `?` | Open Help |
| `Ctrl`+`Z` (`⌘` on macOS) | Undo what you did last |
| `Ctrl`+`S`, `Ctrl`+`O` (`⌘` on macOS) | Save the world, or load a saved one |

Everything works from the keyboard. Choosing a tool with its number key (or its button) puts keyboard focus on the map with the tool's circle in the middle; the arrow keys move the map under it, a tap a little and a held key faster. The circle goes back to the mouse as soon as the mouse moves over the map. Every use of a tool says what it did ("Meteor: 26 killed, 64 injured."), in a notice with an Undo button and to screen readers. `Tab` moves between controls, and `Space` or `Enter` presses the one with keyboard focus; on the map, or after a mouse click, `Space` pauses as usual. The other shortcuts work everywhere except in text boxes. The arrow keys move between the side panel tabs, the options of a choice and the experiments on the start screen, where `Enter` starts the highlighted experiment. On a chart, the left and right arrows read one sample after the other, `Home` and `End` go to its ends, the up and down arrows go from one marked event to the next, `Enter` shows that event on the map and `Escape` closes the readout. In a chart opened with "Enlarge" the same keys work, and `Escape` leads back to the button. The start screen and the list of controls keep focus inside them until closed, and focus goes back to where it was. Screen readers hear a short summary of new events at most every 10 seconds, the charts say where each line starts and ends and when it was highest and lowest, and with the system's reduce-motion setting the camera jumps instead of gliding and animations stop.
Everything works from the keyboard. Choosing a tool with its number key (or its button) puts keyboard focus on the map with the tool's circle in the middle; the arrow keys move the map under it, a tap a little and a held key faster. The circle goes back to the mouse as soon as the mouse moves over the map. Every use of a tool says what it did ("Meteor: 26 killed, 64 injured."), in a notice with an Undo button and to screen readers. `Tab` moves between controls, and `Space` or `Enter` presses the one with keyboard focus; on the map, or after a mouse click, `Space` pauses as usual. The other shortcuts work everywhere except in text boxes. The arrow keys move between the tools, the side panel tabs, the items of a menu, the options of a choice and the experiments on the start screen, where `Enter` starts the highlighted experiment; inside a panel they scroll it. On a chart, the left and right arrows read one sample after the other, `Home` and `End` go to its ends, the up and down arrows go from one marked event to the next, `Enter` shows that event on the map and `Escape` closes the readout. The start screen and Help keep focus inside them until closed, and while Settings is open what it covers cannot be reached.

Keyboard focus is never lost. Closing a menu or panel gives it back to the control that opened it; after an action on a creature (heal, kill, show on map) or in a notice it goes to the map; a name in the Creature tab leads to that creature's name; and when a control with focus disappears by itself, the last place focus was at takes it. The gold focus ring shows while the keyboard moves the focus, and not after a click. Screen readers hear once, briefly, what an action did (paused, the new speed, who was killed, what was undone, the day you went back to), and a short summary of new events at most every 10 seconds; the charts describe their latest values and trend, and with the system's reduce-motion setting the camera jumps instead of gliding and animations stop.

### Mouse

| Input | Action |
| --- | --- |
| Wheel, or a pinch on a trackpad | Zoom in or out at the cursor (`Alt`+wheel changes the brush size) |
| Left-drag | Move the map with Inspect, Add creatures, Disaster and Heal or kill; paint with Remove creatures, Add food, Remove food, Fertilize and Paint terrain |
| Right-drag or middle-drag | Move the map, with any tool |
| Click (Inspect) | Select the creature under the pointer (within 12 pixels of its dot, at any zoom) and show it in the Creature tab; click the same spot again for the next creature there |
| Click on a tribe's name on the map, its camp or its row in the territory legend (Inspect) | Open the tribe's page |
| Double-click (Inspect) | On a creature, follow it up close; on the ground, zoom in there |
| Click (Heal or kill) | Fully heal, feed and rest a creature |
| `Shift`+click (Heal or kill) | Kill a creature |
| Click or drag on the minimap | Move the view |
| Drop a `.json` save on the window | Load it |

### Touch

On a phone or tablet, tap does what a click does and one finger drags the map, which glides on for a moment after a quick swipe (not with the system's reduce-motion setting). A tap picks a creature within 24 pixels of its dot, and a double-tap follows it up close. Right after a tap, presses on whatever has just come up under the finger do nothing.

Pinch with two fingers to zoom. They may land on the buttons around the map too, and when one of them lifts the other drags the map on. A second finger cancels the first one's tap, and a painting tool waits a fifth of a second for it before it starts under a finger that holds still. In the side panel, Settings and Help a pinch zooms the page for reading, and a finger that only scrolls past a slider leaves its value alone. To kill a creature without a `Shift` key, select it and press Kill in the Creature tab. Hints and tool descriptions say "tap" and "pinch" on touch screens, and buttons, tools and option controls are at least 44 px tall.

### Tools

The tools sit on a rail at the left edge of the map, and keys `1` to `9` select them. The options of the selected tool open next to the rail, or as a strip along the bottom of the map on a phone held upright. They fold to one line (the tool, what it will do, an Options button and a cross) as soon as you turn to the map: when the mouse has been on it for a moment, or with the first tap. The tool stays active, so nothing hides what you aim at. Resting the mouse on that line, pressing Options or tabbing into it opens the options again; the cross puts the tool away. While you change the brush size, its circle shows on the free part of the map.

On a phone held upright, and beside an open side panel on any small screen, the tools are behind one Tools button at the top left of the map. It opens a list with their names, and the tool you used last stays beside it. On a touch screen, resting a finger on a button shows its name without pressing it.

- `1` Inspect: select a creature to see what it is doing and why, or double-click it to follow it. The creature a click would select has a light ring under the pointer.
- `2` Add creatures: place a group of adult creatures inside the circle. The options set the group size, the tribe (found a new one, join a living one or none; with 64 living tribes no new one is founded and the group joins the nearest tribe), and the genes, from a few ready-made types or gene by gene with an amount of variation.
  The dot beside Tribe has the color the group will really have on the map: the one the new tribe gets, that of the tribe it joins, or the pale one of creatures without a tribe. The line under the genes says how fast, sharp-eyed, healthy and long-lived (in days) an average creature of the group is.
- `3` Remove creatures: remove every creature inside the circle. They count as removed in the death statistics.
- `4` Add food: add food to every tile under the circle.
- `5` Remove food: strip all standing food from the tiles under the circle. Plants grow back over time.
- `6` Fertilize: make the soil richer, so tiles hold more food and regrow faster. This also repairs overgrazed land.
- `7` Paint terrain: change the land under the circle to the chosen terrain, including impassable walls and deep water.
- `8` Disaster: start a drought, blight, abundance, plague, meteor or cold snap inside the circle, with the intensity and duration you set. The options say in numbers what to expect at that strength and size. A button starts it on the whole map instead; a meteor always strikes one spot.
- `8` Disaster: start a drought, blight, abundance, plague, meteor or cold snap inside the circle, with the intensity and duration you set. A button in the options starts it on the whole map instead; a meteor always strikes one spot. Quick clicks strike again and again; three seconds after the last strike the tool goes back to Inspect, so that a click on a creature that was hit shows it and does not hit it again.
- `9` Heal or kill: click a creature to fully heal, feed and rest it, or `Shift`+click it to kill it. Its death is recorded as "Killed by you", apart from creatures taken away with Remove creatures ("Removed by you").
  - Healing also cures an illness: the creature is then immune for a while, as after a recovery of its own.

Add creatures, Disaster and the painting tools draw a circle that shows where they act; its size is shown in map tiles. Each tool remembers a size of its own: the brushes start small, a disaster starts with a circle that covers a whole camp and its surroundings, and the meteor keeps a separate, smaller size. Remove creatures, Add food, Remove food and Fertilize keep acting while you hold the button still. While the simulation is paused, edits take effect at once without advancing the clock, so the world stays paused at the same tick.

### My tribe

One tribe can be yours. Click the flag beside it in the list of tribes, or "Make this my tribe" in the Creature tab, where it means the selected creature's tribe. A new tribe you place with Add creatures becomes yours by itself, unless you already have a living one; one you gave a name also takes over from that. A notice says so, and one click takes it back.

- The Overview then begins with it: "My tribe: Wolf Pack, 31 members, 2nd of 6, growing". The place counts living members, the direction compares with a day ago. The top bar shows the same in short, also when the side panel is closed. A click on either shows the tribe's camp on the map.
- You are told when it goes to war or makes peace, splits, loses a third of its members within a day, becomes the largest tribe, is down to fewer than five, dies out, or is the last tribe left, each time with the cause: "The Wolf Pack are gone: 61 of 62 died in fights". Settings, Pop-up notices turns this off. When your tribe splits, the larger part stays yours.
- The choice belongs to the world: it is saved with it and survives Undo and going back in time. It never affects the simulation, and another world starts without one.

### Somebody to care about

The Creature tab tells a life. Under what the creature is doing now comes its story from birth, day by day, with the names in it to click, then its family. Why it does what it does, its friends and enemies, its genes and its skills are folded. The dead keep their story: the 1,500 who died last, those with many children longer, and favorites with their parents and children for good.

- Find a creature: with nobody selected, or after "Find another", the tab lists all creatures. Search by name (this also finds the dead), choose a tribe, who (hungry, ill, hurt, old, favorites, dead) and an order (age, children, living descendants, kills, food shared). Above the list stand your favorites and the records of this world, counted among the creatures still on record (the last 6,000; the kills and shared food of the dead only while their story is kept). The arrow keys move through it, and `Enter` opens a creature.
- The star makes a creature a favorite. It has a small gold star on the map, a notice tells what happens to it (a child, a fight, hunger, an illness, its death), and when it dies you can go on with one of its living children. Favorites belong to their world and are saved with it. They change nothing in the simulation.
- Feeding and healing are answered: "You brought food to 23 of the Simlyiarari. 10 of them were starving.", "Kru is healed and fed. Before: health 48%, hunger 75%." The food shows on the map where it falls and a healed creature glows for a moment. Both stay in the life story, with what came of them.
- "Who needs help", the last line of Now in the Overview, counts the starving, the ill and the badly hurt. A click goes to the one worst off.
### Goals

Two experiments can be played for a goal. The switch "With a goal" stands in their description on the start screen and is off unless you turn it on. Without it, nothing about goals appears anywhere.

| Experiment | Goal | What counts |
|---|---|---|
| Survival of the Fittest | Bring them through the first winter | At least 120 creatures alive when spring comes on day 13; those you add, and their descendants, do not count |
| Two Civilizations | Let a small tribe of your own last 20 days | Place at most 20 creatures as a new tribe; 20 days later it must still have members, and those you add later do not count |

- One line above "Now" in the Overview says what to reach and how it stands. The x beside it leaves the goal, and the world goes on.
- Once the goal is decided, time stops and one notice says how and why, with "Try again" (the same world from its first day) and "Go on".
- Every tool is allowed. The simulation knows nothing of the goal and never helps: a run with a goal goes exactly like the same run without one. The goal is saved with the world, going back in time opens a decided one again, and a link to a run leaves it out.

### Undo, going back and continuing

- **Undo** (the curved arrow in the top bar, `Ctrl`+`Z`, or the button in a notice) takes back the last thing you did to the world: a disaster, a kill, a brush stroke, a changed setting. The world returns to the moment just before it, creatures and random numbers included, and goes on as if you had never done it. Where the map itself shows what you did (a meteor, new creatures, painted land), the arrow lights up for a moment instead of a notice that would cover the place.
- **Go back in time** (the clock next to it) opens a timeline of the whole run: how many creatures lived, the days, and a mark for each disaster, war, outbreak, new tribe and lost tribe and for each thing you did. Drag it, or use the arrow keys (an hour; with `Shift` a single tick; `Page Up` and `Page Down` a day): it shows the day, the clock and what happened then, and "Go to" takes you to exactly that moment. A click on a mark goes to shortly before that event. While you only watch from there, everything happens as it did, your own later changes included. The first new thing you do starts a new branch. The run you left is kept to its end, and "Back to my run" returns to it. In a branch, the Overview offers "Compare with my run as it was", which lets both go on side by side.
- **Pause on day** (in the same panel) stops time at the first moment of the day you give, at any speed.
- **Start paused** (on the start screen, under Options) lets a new world wait at its first moment until you press Play. The choice is remembered.
- **Time stops at big moments**: when [your tribe](#my-tribe) goes to war, splits, is about to die out or has died out, and when one of your favorites is close to death or has died. The "Paused" label on the map says what happened and why, with "Take me there", and Space goes on. Without a tribe of your own and without favorites nothing stops. In Settings, under Notices, you can choose "Never", or "For everybody": then time also stops when any other tribe that once had ten members is down to fewer than five or has died out, when an epidemic spreads, and when nobody is left. A stop is only a pause: the world is the same with and without it.
- **Compare with a world without it** (in the Overview, after you did something) runs a second copy of the world, from the moment before your action, in the background. A card then shows both side by side: a plain sentence, a chart, and the creatures, births, deaths, tribes and genes that differ.
- **Would it happen again?** (a fold in the Overview) repeats the experiment in 6, 10 or 20 other worlds in the background, each once untouched and once with your changes, until now or until a later day. You choose beforehand what to compare: creatures alive, births, deaths, their causes or tribes. The answer leads with the size ("fewer creatures alive in 9 of 10 other worlds, typically 54 fewer") and says whether luck alone could explain it (a sign test over the pairs of worlds, clear at p = 0.05 or less). A table lists the genes that moved the same way in nearly every world, corrected for looking at all of them at once and measured against the neutral color gene. "Numbers (CSV)" saves one row per world, group and day.
- **Continue where you left off:** the app keeps your last eight worlds on your device. It stores the current one every 20 seconds while it runs, when you leave the page, and before another run replaces it. The start screen lists them, and after Restart, New seed, Replay or loading a file a notice offers "Back to my run". A world that is open in two tabs is kept once for each of them, so that neither tab overwrites the other's. Only when the browser cannot store the world (private windows, a full disk) does the app ask before a run is replaced, and offers to save it as a file first.

You can always go back as far as the first moment of the run. The app keeps an exact copy of the world at some moments, more of them close to now than long ago, and runs forward from the nearest one, which takes up to a few seconds in a large world. The copies need at most about 120 MB on a computer and 45 MB on a touch screen. The last three runs you left are kept (two on a touch screen). Only the latest 5,000 of your actions are recorded; before the oldest of these, only the kept moments themselves can be reached.

### Screen

The top bar shows the Experiments button with the experiment name, play/pause, single step, the speed control (¼× to 64×, and Max), Undo and Go back in time, then the calendar, the population and, if you have one, [your tribe](#my-tribe). Settings, Help and a button that shows or hides the side panel sit on the right. When your computer cannot keep up with the chosen speed, the speed label is marked and its tooltip says so.

A first visit begins with four things to try, in a small box at the bottom of the map: meet someone, help someone, drop a meteor and build a wall, in any order. Choosing one moves the map to a good place, takes the right tool and says in one sentence what to do. Afterwards one sentence tells what happened in this world and what to look at next, and the meteor, the wall and the help offer Undo. The cross closes the box for good ("Things to try" in Help brings it back), and only then does the map key open by itself. Which of the four you have done, and that you closed them, is kept in `localStorage` too.

Creatures move in steps, one per tick, and the map draws them gliding from each step to the next, at every speed except Max. Clicks, the rings and the follow view go by the place where a creature is drawn.
Creatures move in steps, one per tick, and the map draws them gliding from each step to the next, at every speed except Max. Clicks, the rings and the follow view go by the place where a creature is drawn. While the world is paused and nothing on the map changes, the map is not drawn again, which saves battery.

Night darkens the map. Above 8×, where nights would pass as flashes, and when the device is set to reduce motion, the map keeps an even daylight; the sun or moon next to the calendar still shows the time of day.

On a phone or a small window (narrower than 700 px or shorter than 500 px at the default text size, which includes a desktop at 200% zoom), the side panel starts closed so the map gets the screen. On a narrow screen held upright the top bar takes two rows and the side panel opens as a sheet under the map, with its own close button; picking a tool closes the sheet. A phone on its side keeps one row, with the panel beside the map. The day and the number of creatures are always in the bar: where it gets tight the year makes way first, then the season. Hiding or showing the panel, or turning the phone, keeps a whole-map view showing the whole map. When the map is too short for every tool, the tool rail wraps into more columns. Text, controls and these breakpoints follow the browser's text-size setting, so large text gets the same small-screen layout instead of an overflowing top bar.

On the map, Layers (top right) picks the data shown over the terrain (food, fertility, density, territory, disease or climate), or Color by gene, which colors every creature by one trait (speed, body size, eyesight and so on) on a color-blind-safe scale from dark blue (low) to yellow (high), with a legend that marks the average at the start and now. The last trait of that list, Color, shows every creature in the color it was born with, whatever its tribe. It also toggles tribe camps, names, connections, trails and routes, the vision radius and the minimap. The buttons at the bottom right zoom in, zoom out and show the whole map; zooming in heads for the selected creature, else the nearest group of creatures, never empty ground. Map key (top right) explains the dots, rings, camps, territory and lines. Hovering over a creature shows a short card about it.
On an upright phone the map fills the screen, and a world opens close to where most is going on: at your own tribe, else at the largest one. The button under plus and minus shows the whole island, and the small picture on it shows which part you are looking at. The Map key stays closed on small screens until you open it. Tapping a creature opens the sheet and brings the creature to the middle of the map above it. Drag the top of the sheet up to read it in full height and down to close it, or use the arrow and the cross there.

When the last creature has died, the map says so and offers three ways on: go back in time, add creatures, or start again from day 1.

On a computer the side panel is wider on large screens, and its left edge can be dragged to make it wider or narrower (or tab to it and use the arrow keys). The width is remembered; a double click or `Enter` puts it back.

On the map, Layers (top right) picks the data shown over the terrain (food, fertility, density, territory, disease or climate), or Color by gene, which colors every creature by one trait (speed, body size, eyesight and so on) on a color-blind-safe scale from dark blue (low) to yellow (high), with a legend that marks the average at the start and now. It also toggles tribe camps, names, connections, trails and routes, the vision radius and the minimap. The buttons at the bottom right zoom in, zoom out and show the whole map; zooming in heads for the selected creature, else the nearest group of creatures, never empty ground. Map key (top right) explains the dots, rings, camps, territory and lines. Hovering over a creature shows a short card about it.
On the map, Layers (top right) picks the data shown over the terrain (food, fertility, density, territory, disease or climate), or Color by gene, which colors every creature by one trait (speed, body size, eyesight and so on) on a color-blind-safe scale from dark blue (low) to yellow (high), with a legend that marks the average at the start and now. The last trait of that list, Color marker, shows every creature in the color it was born with, whatever its tribe. It also toggles tribe camps, names, connections, trails and routes, the vision radius and the minimap. The buttons at the bottom right zoom in, zoom out and show the whole map; zooming in heads for the selected creature, else the nearest group of creatures, never empty ground. Map key (top right) explains the dots, rings, camps, territory and lines. Hovering over a creature shows a short card about it.

The side panel has four tabs:
Map key, beside it, says what the dots, rings, houses and marks mean; when you zoom in it adds the close-up ones (eating, resting, fleeing, hurt and so on). It is closed at first on phones and small windows, and wherever it would hide a creature. Help shows the same key with more words, and gestures instead of keys on a touch screen.
On an upright phone the map fills the screen, and a world opens close to where most is going on: at your own tribe, else at the largest one. The button under plus and minus shows the whole island, and the small picture on it shows which part you are looking at. The Map key stays closed on small screens until you open it. Tapping a creature opens the sheet and brings the creature to the middle of the map above it. Drag the top of the sheet up to read it in full height and down to close it, or use the arrow and the cross there.

When the last creature has died, the map says so and offers three ways on: go back in time, add creatures, or start again from day 1.

On a computer the side panel is wider on large screens, and its left edge can be dragged to make it wider or narrower (or tab to it and use the arrow keys). The width is remembered; a double click or `Enter` puts it back.

On the map, Layers (top right) picks the data shown over the terrain (food, fertility, density, territory, disease or climate), or Color by gene, which colors every creature by one trait (speed, body size, eyesight and so on) on a color-blind-safe scale from dark blue (low) to yellow (high), with a legend that marks the average at the start and now. It also toggles tribe camps, names, connections, trails and routes, the vision radius and the minimap. The buttons at the bottom right zoom in, zoom out and show the whole map; zooming in heads for the selected creature, else the nearest group of creatures, never empty ground. Map key (top right) explains the dots, rings, camps, territory and lines. Hovering over a creature shows a short card about it.
On the map, Layers (top right) picks the data shown over the terrain (food, fertility, density, territory, disease or climate), or Color by gene, which colors every creature by one trait (speed, body size, eyesight and so on) on a color-blind-safe scale from dark blue (low) to yellow (high), with a legend that marks the average at the start and now. The last trait of that list, Color marker, shows every creature in the color it was born with, whatever its tribe. It also toggles tribe camps, names, connections, trails and routes, the vision radius and the minimap. The buttons at the bottom right zoom in, zoom out and show the whole map; zooming in heads for the selected creature, else the nearest group of creatures, never empty ground. Map key (top right) explains the dots, rings, camps, territory and lines. Hovering over a creature shows a short card about it.

The side panel has three tabs:

- Overview: a few sentences about what is happening now; "How they're changing", a plain sentence comparing the creatures alive now with the founders (for example "Since day 1, creatures are 11% faster and more peaceful, and breed more often"), which names only changes clearly larger than chance, links each trait to its Genes chart and can color the map by it; key numbers with trend lines, the population chart with export buttons under it, and the list of tribes. Small marks on the time axis of every chart show when something happened: your own actions (gold, with a dashed line), disasters, wars, illness, and tribes that split or died out. The readout names what happened near the pointer; a click or a tap on a mark lists the events and shows the place on the map. More charts open below it: tribe sizes, births and deaths, health, energy and hunger, food and soil, causes of death, gene distributions over time and behavior. One choice of the time range, all days or the last 20, 5 or 1, holds for every chart. "Enlarge" opens a chart over nearly the whole window with the same readout and marks; a phone held sideways is filled by it. Births, deaths and causes of death are counted over the last day everywhere: in the charts and in the key numbers. While the world is paused, the charts end at this very moment, not at the last sample.
- Overview: a few sentences about what is happening now; "How they're changing", a plain sentence comparing the creatures alive now with the founders (for example "Since day 1, creatures are 11% faster and more peaceful, and breed more often"), which names only changes clearly larger than chance, links each trait to its Genes chart and can color the map by it; key numbers with trend lines, the population chart with export buttons under it, and the list of tribes. Small marks on the time axis of every chart show when something happened: your own actions (gold, with a dashed line), disasters, wars, illness, and tribes that split or died out. The readout names what happened near the pointer; a click or a tap on a mark lists the events and shows the place on the map. More charts open below it: births and deaths, health, energy and hunger, food and soil, tribe sizes, causes of death, gene distributions over time and behavior, over all days or the last 20, 5 or 1.
- Creature: what the selected creature is doing now and its needs; its life story from birth, day by day in plain sentences, with every creature named in it to click; its family; and, folded, why it does this (the options it weighed, as bars, with words from strongest to faint), its friends and enemies, its genes (each raw value from 0 to 1 next to the trait it gives) and its skills. Buttons follow, heal or kill it, and the star makes it one of your favorites, who are kept with the world. A dead creature still tells its story, and a button goes on with its youngest living child.
- "How they're changing" (in the Overview) names a change only when chance does not explain it: the app passes made-up genes that do nothing down the world's own family tree to see how far luck alone moves an average, and a change has to be three times as large. (In very long runs the family tree is trimmed; luck is then estimated from the numbers of births and deaths.) It says whether the change happened inside the tribes or because some tribes grew and others shrank, and how far the neutral color gene moved for comparison. "The numbers behind this" lists the averages, the size of each change and what chance could do. After a large addition of creatures the comparison starts anew and says so ("Since day 3, when 200 creatures were added"). The button that colors the map by a trait also takes the colors off again.
- Creature: the selected creature's current action and needs, the options it weighed (as bars, with words from strongest to faint), the creatures it knows, its family, genes (each raw value from 0 to 1 next to the trait it gives), skills and life story, with buttons to follow, heal or kill it.
- Tribe: a page about one tribe. It says in this order who they are and who founded them, how they are doing (members over time, births and deaths per day), what they die of, friends and enemies with the dead on both sides, the tribes they came from and that split from them, notable members (founder, oldest, most children, most kills), food and land, and how they differ from everybody else in plain words; "All numbers" unfolds the exact counts and the average genes. A click on a tribe opens its page: in the list of tribes, on the map, in the event log, in a sentence of the Overview or in the Creature tab. A tribe that is gone keeps its page, which says why it ended (the world remembers its last 64 tribes). "All tribes" lists the living ones and those that are gone.
  - Names are links: a tribe or a creature named in the event log, in the sentences under Now or on a tribe's page opens its page with a click or `Enter`, also when it is dead or gone. A name is matched by its number, never by guessing between two that share it, so a few names stay plain text. In the list of tribes each row also says how much of the land the tribe holds.
- Events: a chronicle, newest first, of the latest 400 events. Click a kind (Fights, Tribes, Births and deaths, Disasters, Disease, Evolution, World, You) to see only that kind, and click it again to see all; the number on a kind is the number of events it shows. The search box finds a name or a word. Click an event to see where it happened. Everything you did is under You, and a disaster you started is under Disasters as well. The seasons and the experiment's own setup and scheduled events are under World. A brush drag is one entry with its totals, and actions with no effect (such as removing food from bare ground) are not logged. Each disaster has one entry when it starts, with its place and width, and one when it ends, with the deaths of its kind in its area. A death inside several disasters is counted once, for the strongest of them. The entry says so when another disaster of the same kind goes on there. After a disaster you started, it says what came of it: who starved, how many of the creatures there moved away, or that everyone got through it. A plague ends in the log when nobody is ill any more, with the number of cases, recoveries and deaths. From the first minute the log also notes firsts (the first birth, the first grandchildren, the first deaths from hunger, fights and disease), population doublings and halvings, and a short summary of each day.
- Evolution and daily entries in the log: once a day the log notes every trait whose average has moved by another 8 points out of 100 since the founders, by the same rule as the Overview ("Evolution since day 1: creatures are 13% faster"). Each day's summary counts births, creatures that were added and deaths by cause; after two weeks one entry covers up to five quiet days.
  - It tells the story of the peoples: what started a war, how long it was and what it cost; a tribe that splits, with the friendship and the wars it starts out with; the first meeting of two peoples that had lived apart; a tribe that has lost half of its members, or has only a few left; and how a tribe came to its end: what its last members died of, who killed most of them, or whom they joined.
  - Records are told when they are beaten: the most children (from 6 up), the most kills (from 3 up) and the greatest age (from 10 days up). So are the death of a founder who leaves a large family or a large tribe, and a famine when it begins and when it is over.

The Settings drawer holds:

- World rules: toggles for overgrazing, seasons, day/night and tribes, and under More settings the 12 sliders defined by `PARAM_SPECS` in `src/sim/config.ts` (mutation rate, mutation size, reproduction rate, plant regrowth, food capacity, environmental harshness, random disasters, disease virulence, aggression bias, cooperation bias, mate compatibility and population cap), with a button that resets them to the experiment's values. Each change is recorded as an intervention, so it replays deterministically.
- This run: the seed box, Restart (from the beginning with that seed, without your interventions), New seed, Replay my interventions (restart and re-apply them at the ticks you made them), and Copy a link to this run (see [Controls](#controls)). A link holds up to 8,000 characters; when you did more than fits, the app says so and offers the plain link and a save file instead.
- The number on Replay my interventions counts what you did in this run; a brush stroke or one drag of a slider counts as one.
- Save and load: save the world as a JSON file in your Downloads folder (named by experiment, seed, day and tick, such as `artificial-life_eden_seed12345_day18_t6949.json`), or load one, and export the time series or the creatures as CSV (see [Exporting data](#exporting-data)).
- Notices: pop-up notices for wars, tribes dying out, epidemics, big disasters and population crashes, and for what happens to [your tribe](#my-tribe).
- Performance: ticks and frames per second.

### Exporting data

Exports are built in the browser and downloaded as files; nothing is sent anywhere. The buttons sit under the population chart in the Overview, and the three CSVs are also under Save and load in Settings. File names carry the experiment, what was changed, the seed and the day, so a control and a treatment never share a name: `artificial-life_fittest_seed42_day16_timeseries.csv` and `artificial-life_fittest_plant-regrowth-0.30_2-actions_seed42_day16_timeseries.csv`.

- Time series CSV: one row per stats sample (every 30 ticks; older history is merged into longer rows, see `ticks_since_last_row`) and a last row for the moment of saving. Columns: `tick`, `day` (a decimal on the calendar the charts use, so `floor(day)` is the day the clock shows; one day is 600 ticks), `calendar_day`, `time_of_day`, the population, births, added creatures and deaths since the last row (so each population is the one before plus births plus added minus deaths), deaths by cause, `births_last_day` and `deaths_last_day` (the counts over the last day that the charts and the key numbers show), average health, energy and hunger in percent, average age in days, food on the map, average soil fertility, infected, new infections and recoveries since the last row, immune, tribes, mean and highest generation, fights and food shares, agents per role, the mean and standard deviation of every gene by name (`gene_speed_mean_0to1`, `gene_speed_sd_0to1`, ...), the run (`experiment`, `seed`, `your_actions_so_far`, which counts what you did with the tools, and one `setting_<name>` column per setting, each as it was at that row) and one `tribe_<id>_<name>_members` column per tribe. Averages are empty while nobody is alive.
- Creatures CSV: every living agent now, with id, name, tribe, generation, parents, age in days, role, action, position, health, energy and hunger, skills, each gene as its raw value from 0 to 1 (`gene_<name>_0to1`) and the traits they give (speed in units per tick, vision in units, maximum age in days and so on), and the same columns about the run. Sort it by any column to find agents.
- Settings and actions CSV: the experiment, the seed, every setting at the start, every setting you changed and every action with its tick, day, place and size, and a link that runs it all again. The `exact` column holds each of them as the simulation got it: with them the same world can be run again, tick for tick.
- Charts PNG: the charts open in the Overview, with their whole titles, legends and marks, as one image on white, 1,200 pixels wide or more, headed by the experiment, the seed, what was changed and the day. Open sections under More charts first to include them. "Save" at a chart, or "Save picture" when it is enlarged, makes such a picture of that chart alone.

Text in the CSVs that a spreadsheet would run as a formula (a tribe named `=1+1`) gets an apostrophe in front. The files are UTF-8. A byte order mark stands at the start only when a name has a letter outside plain English: Excel needs it to read such letters, while base R would take it for a part of the first column's name (read such a file with `fileEncoding = "UTF-8-BOM"`).

### The story of this world

"Read the story of this world" in the Overview opens one page about the world on screen: a title and a headline, the map, what happened (the six to ten events that mattered most, each marked on a chart of the population), the tribes and what became of them, who is worth remembering, how the creatures changed, what you did and what came of it, and the address that starts the same world. It is also in Settings, on the start screen while a run is waiting, in the notice about a run that was just replaced, and offered when everyone has died. Every sentence comes from the world's own records; what is not on record is left out. The world stands still while the page is open.

Print it or save it as a PDF (one or two pages of A4 or Letter), save it as a picture (PNG, 1,240 pixels wide), copy it as text, or copy the link to the run. On phones, Share hands a shorter picture to the system's share sheet.

The camera button at the map takes a picture of this moment: the map as it is on screen, without the controls, with the latest news above it and the day below ("I dropped a meteor in the east. It killed 8 creatures and injured 32."). Save it, or on a phone share it.

"Its life on one page" under the life story of a creature opens the same kind of page for one creature, alive or dead: who it is, a close look at it while it lives, its days in order from birth with what you did for it in bold, and its family. It prints, saves as a picture, copies as text and is shared like the story of the world.

## Experiment presets

Each preset is a declarative `ScenarioDef` in `src/sim/presets.ts`. It sets the config, the world-generation options, the starting populations (gene templates and tribes) and the scheduled events, plus a list of what to watch for, which the start screen shows.

| Preset | Setup | What it explores |
| --- | --- | --- |
| Garden of Eden (`eden`) | Twice the plant regrowth, 1.5× food capacity, cheap metabolism and no random disasters. Three gentle tribes. A bloom on day 5, and from day 9 a dry season of five days every twelve days | Growth with selection relaxed: how fast the tribes fill the island, what finally limits them, what happens when their territories meet, and what a few lean days do to a crowd: hardly anyone is born, the crowd shrinks, and a baby boom follows the rain |
| Survival of the Fittest (`fittest`) | Scarce food, wide deserts, 1.6× harshness, 1.5× aggression and a raised mutation rate. Four groups of very diverse loners. Drought on day 4, frost on day 8, plague on day 11 | Selection under pressure. A short boom ends in a crash, because the founders grow old together and the hungry have too few children (seed 42: 222 at the end of day 1, then 95 at the end of day 10), and the survivors are faster and more fertile. Also whether loners still band together into tribes |
| Two Civilizations (`two-civs`) | A river with three fords splits the island. Gentle foragers who gather food well live in the west and big, aggressive raiders in the east, and the two peoples start at war as old rivals. A western harvest on day 6 and an eastern drought on day 10 | Raids across the river, with no intervention needed: raiding parties cross the fords, sleep out on the march, plunder the foragers' stockpile and carry the loot home. Also which people grows faster, the foragers who gather food or the raiders who take it |
| Evolution Laboratory (`evolab`) | About 3× the mutation rate, strict mate compatibility (0.2), sparse plants and a mountain range with passes. Four tribes, one in each corner, each with a build of its own: small and lean, big and slow, fertile and short-lived, fast. Every 2 days a drought, cold snap or bloom hits the next corner | Local adaptation and speciation: peoples that hardly mix, gene histograms with more than one peak, and creatures driven out of their corner by the climate |
| Civilization Collapse (`collapse`) | A lush world whose plants regrow at half speed, with one big, fast-breeding tribe, overgrazing on and a cap of 1,400. Global drought plus a heartland blight on day 9, a global cold snap on day 11, and rain returning only in the north-east on day 15 | Overshoot, soil degradation (fertility overlay), starvation collapse and recovery. The tribe lives off its stored-up plants and outgrows the land (seed 42: 971 at the end of day 10), the famine after the drought kills almost nine in ten (118 left at the end of day 16), and once the rain is back the survivors start to multiply again |
| Plague Island (`plague-island`) | Five small islands joined only by narrow crossings of shallow water, with one crowded, sociable tribe on each. Half of every tribe is born with a weak immune system and half with a strong one. Plague in the central harbor on day 4, and every 3 days on the next island | Outbreaks that race through one camp while water keeps them from the next, survivors who stay immune for days, and immunity rising from outbreak to outbreak |
| Wolves Among Sheep (`predators`) | About 200 small, gentle foragers and 12 giant raiders who are fast and strong but gather plants poorly, on land with less food than normal. A kill is a meal. A second pack of ten arrives on day 7 | Predator and prey: raiders who hunt from the first week on and double in number within days, and what the hunt does to the number and the genes of the foragers |

## How the simulation works

### Agents and needs

Each agent has a stomach (hunger = 1 − food/maxFood), health, energy (stamina, restored by resting) and the food it carries, which it can share or deposit at camp.

Every few ticks, and sooner when threatened, a utility-AI brain scores 14 actions and picks the best one: idle, wander, explore, forage, eat, rest, flee, attack, share, mate, socialize, go home, deposit and withdraw. The Creature tab shows the options it weighed and a plain-language "thought".

The stronger a need, the less an agent will put off or put up with. A hungry agent walks past scraps to a rich patch; a starving one takes the nearest meal it can reach alive. An exhausted agent rests before it starts a fight. Fear rises at once and wears off over 2 to 3 seconds at normal speed, and whoever is in a fight stays in it until it is hurt or the odds turn against it, so agents do not flicker between fighting and running.

Agents also have:

- short memories of rich food spots (4) and dangerous places (3)
- a planned route when the straight way is blocked (see [Navigation and migration](#navigation-and-migration))
- a trek it keeps to through detours: to greener land when it is starving on spent land, or out to an enemy camp and home again on a raid
- skills (forage, combat, social) that improve with practice
- an emergent role (forager, warrior, caretaker or explorer), chosen by comparative advantage
- a personal life log of up to 20 entries (brawls make way for milestones). When it dies, the log stays with its lineage record, together with its genes, role, skills, lifetime counts and closest friends and enemies

Agents die of hunger, old age or disease, in fights or in disasters, or when you kill or remove them.
Agents die of starvation, old age, combat, disease or disasters, or when you remove or kill them.

### Navigation and migration

Agents walk straight at their goal and slide around small obstacles such as a rock or a short wall stub. Terrain sets their pace, and shallows and mountains are the slowest. A diagonal step never squeezes between two blocked tiles that touch only at a corner.

When the straight line is blocked (a river crossed only at shallow fords, a lake, a wall you painted), the agent plans a route with A* over the tile grid. Step costs follow terrain speed, so routes favor open ground and use slow shallows only where they must. The tile path is smoothed to a few waypoints with an exact line-of-sight walk, and a shortcut is taken only if it is walkable and no slower than the path it replaces. Walkable land is labeled into connected regions, so a goal on another island or behind a closed wall is rejected at once instead of searched for.

An agent on a route turns toward its next waypoint only once it can see it. It re-plans from where it stands if it stops making progress, and it treats a maze too large for one search as a chain of partial routes. Painting terrain disturbs routes only when it changes what is walkable, and then only the routes whose remaining legs are actually blocked are re-planned.

Routes lead to places: food when the near bank is bare, the tribe's camp, an enemy camp to raid, and exploration and migration goals. Juveniles also follow their mother across a ford by route. Chasing or meeting another adult still needs a straight line, because a long detour never catches a moving target.

A hungry agent on land grazed bare, with no camp store to fall back on, looks farther afield (up to about 3× its usual range), and lush-looking land catches its eye even far beyond its perception. Once it has spotted land that really is greener, it commits to a trek there. It keeps going through a bite of scraps, a fight or a night's sleep until it arrives, finds lush land, is fed, or gives up after 3 days. Treks avoid active plague and meteor zones and are dropped if the destination becomes unreachable. Robbing food within reach, or a rich patch in sight, still comes first.

Route searches share a per-tick budget of 12,000 node expansions, with at most 10,000 for one search, and a search starts only when the tick can afford it. An agent refused for budget keeps walking while the way ahead is open, stops at the obstacle and tries again a few ticks later; after several refusals in a row it may overdraw the budget (one agent per tick). All agents share one object shape, so the route fields do not slow the hot loops. Routes are part of the save, so a loaded run follows the same waypoints.

To watch this, select an agent with Trails and routes switched on in Layers. While the agent follows a planned route, the route appears as a dashed ochre line with dots at the waypoints. The Creature tab says when the agent is following a route, working one out, migrating or on a raid, and when it has no way there on foot.

### Genes and trade-offs

There are 12 genes, each in [0, 1], and `genetics.expressTraits` turns them into traits. Every benefit either costs food every tick or comes with a built-in drawback, so a gene spreads only where the environment rewards it. The app shows them under plain names, given in brackets where they differ; saves and CSV files keep the technical names.

| Gene | Benefit | Cost |
| --- | --- | --- |
| speed | reach food, escape | muscle upkeep; movement cost ∝ v²·size; tires |
| size (Body size) | health, stomach, strength, cold resistance | higher basal burn and movement cost; matures later |
| perception (Eyesight) | sees food and danger from afar | small neural upkeep |
| metabolism (Hunger rate) | faster healing and stamina recovery, body heat | multiplies all upkeep (0.6× to 1.5×) |
| fertility (Breeding drive) | breeds on an emptier stomach, shorter cooldown | each child starts with less food (r- vs K-strategy) |
| longevity (Lifespan) | longer life | repair upkeep every tick |
| immunity | resists disease | immune upkeep every tick |
| efficiency (Food per bite) | more food per bite | digestive upkeep |
| aggression | fighting and stealing | injuries |
| sociability (Friendliness) | company and tribe affinity | crowding |
| altruism (Generosity) | sharing and helping | food given away |
| hue (Color marker) | none (neutral marker) | drifts by mutation, so family lines keep a color of their own. Creatures in a tribe are drawn in the tribe's color: Layers, Color by gene, Color marker shows this one instead |
| sociability | company and tribe affinity | crowding |
| altruism | sharing and helping | food given away |
| hue (Color) | none (neutral marker) | drifts by mutation, so family lines keep a color of their own. Creatures in a tribe are drawn in the tribe's color: Layers, Color by gene, Color shows this one instead |

### Reproduction

Two fertile adults produce a child. Its genes come from crossover with mild gene linkage, followed by Gaussian mutation (`mutationRate`, `mutationSize`). Close kin cannot mate.

An agent is fertile when it is an adult and not senescent, off the post-birth cooldown, well fed (the stomach threshold depends on the fertility gene), rested and at least half healthy. The couple also needs a lush home range: the standing food on the tiles around them must be above a threshold, which is lower for high-fertility genomes. Grazed-down land, crowded camps included, therefore stops births long before famine, and this density dependence is what levels populations off. The Creature tab spells out which condition an agent is missing.

Mates must be within `mateCompatibility` of each other in genetic distance (the mean absolute gene difference, hue included). A low value causes reproductive isolation and speciation. A capped lineage registry tracks generations and family trees.

### Social life and tribes

Agents form relationships, and each agent keeps up to 12. A relationship has an affinity from −1 (enemy) to +1 (close friend) and a kinship flag (parent/child or sibling). Socializing and gifts raise affinity, and fights lower it. The genes, together with the global `aggressionBias` and `cooperationBias`, set how likely agents are to fight, steal or share.

Competition and conflict come from traits. Each agent weighs every outsider it sees against four motives: food (robbing a carried load, or contesting a scarce patch someone is eating from), territory (outsiders on the tribe's land near camp), war or a personal grudge, and joining a friend's fight. It then weighs the odds (its own strength and allies in reach against the other side's band) and its boldness (aggression gene × bias, combat skill, health, and desperation when starving). Hostility is weaker toward genetically similar agents and allied tribes. Timid agents keep clear of fierce strangers, and badly hurt fighters flee. Escalation saturates, and enmity cools when the sides stop meeting. Presets with gentle genomes stay peaceful, and the harsh ones fight.

Robbing and hunting follow one rule for everybody. Nobody runs after a meal that gets away: an agent compares its own speed and stamina with the other's, and the gap between them. A chase costs what running costs, every blow costs extra stamina, and a kill is a meal: the killer eats the body (about 60 food for an average adult, more for a big one) and most of what was in its stomach.

Each tribe has a camp with a shared stockpile. Members deposit food there and withdraw it, and in cold weather the camp halves cold stress for members nearby. A tribe also tracks its territory (tiles controlled), roles, mean genes and relations with other tribes, from −1 (war) to +1 (alliance). Tribes split (fission) when they grow past ~120 members or spread far from camp, and daughter tribes start as friends of the parent. Each tribe gets one of 12 colours picked to stay apart for colour-blind viewers too (they differ in lightness as well as hue), chosen when the tribe is founded to be as different as possible from the living tribes, so a daughter never looks like its parent. Each colour also has a marker shape (circle, square, triangle and so on) that is drawn next to the camp name, in the territory legend and in the panels. With more than 12 living tribes, a new one shares the color of a small tribe far away and gets another marker shape, so two living tribes never have the same color and shape. The members of a band under 5 merge into a larger neighboring tribe they like. A tribe goes extinct when its last member dies. Typical worlds hold roughly 5 to 15 living tribes per 1000 agents.

Tribes at war raid each other's stockpiles. A tribe at war sends its bold, fit members against the enemy camp. A raid is worth less the farther they must walk, measured along the route they would take, across a ford if need be. A raider that sets out commits to the march: it keeps going through detours, sleeps where it stops at night (wading out of a ford first) and does not turn home early. It turns back when it is hurt or loaded, when the war ends, when it comes close enough to see that the enemy store is empty, or when the camp cannot be reached or the trek runs out. Then it carries any loot home. Raiders do not court while they are away, and their children stay home. Members away on a raid do not pull their camp after them, claim land where they walk or count toward a split.

A preset can make two founding tribes old rivals with a starting relation. Their enmity cools much more slowly than other relations, passes to their daughter tribes and ends only when they make peace. Two Civilizations starts its two peoples at war this way.

### Ecology, seasons and weather

There are 8 terrain types, each with its own food capacity, regrowth rate and movement cost: deep water (impassable), shallows, sand, grassland, forest (rich but slow), desert, mountain (very slow, almost no food) and wall (built by you, impassable).

Plant food grows on tiles. Regrowth scales with terrain × soil fertility × season × active disasters × `foodRegen`. With `overgrazing` on, a tile stripped bare loses fertility, which slowly recovers toward its natural level.

A day lasts `dayLength` ticks (default 600) and a season lasts `daysPerSeason` days (default 3), so the default year is 12 days, or 7,200 ticks. Night shortens vision, and most agents sleep from dusk to dawn. Members of a tribe first walk to their place at camp if they can be there in good time, children go to their mother, and whoever is too far out sleeps where it is. Danger and real hunger keep agents up. Spring, summer, autumn and winter change the temperature and plant growth. Cold raises metabolic cost; size and metabolism help resist it.

### Disasters and disease

Disasters happen at random (`disasterRate`, switched on or off on the start screen), on a preset's schedule or when you trigger one, and there are six kinds:

- drought: plants grow far slower, the standing ones wither, and thirsty agents need more food. Most agents leave the area within a day; the hungriest may starve
- blight: nearly all standing plants rot at once, regrowth slows, and the soil loses part of its fertility, a little of it for good
- abundance: the area fills with food, plants grow up to three times as fast, and the pause between two births is shorter, so a crowd gathers and grows
- plague: a share of the agents inside falls ill at once, and the area stays contagious as long as it lasts. The weak and the old die first, and the others end up immune for a few days
- meteor: everyone in the middle of the impact circle dies and those around it are wounded (at 100% intensity the inner four fifths of the circle is deadly, at 30% a little under half), and the land is scorched into a crater. A camp it hits loses half to all of its stored food. The map shows a flash, a shockwave and a crater that cools to a scorch mark, with the number killed and injured over it
- cold snap: the temperature plunges, so agents burn more food to keep warm, and plants freeze

Intensity decides how much. Up to 40% a drought, a blight or a cold snap only slows growth; above that it also withers the plants that stand there, and from 80% on hardly any are left after a day. On the whole map, where nobody can walk away, these three wither half as much, and a plague starts with a quarter of the share that falls ill in a circle. The world's own droughts, blights and cold snaps stay between 40% and 70%.

On the map each local disaster is a tinted, outlined circle with a texture for its kind, and its label counts the deaths in the area that are credited to it ("Drought: 12 starved"; where disasters overlap, to the strongest one). The label stays for a few seconds after the disaster is over.

Random disasters are scheduled from their own random stream (`Simulation.disasterRng`), derived from the seed and saved with the world. Nothing else draws from it, so for a given seed they start at the same ticks with the same kind, size, intensity and duration whatever you do; your interventions cannot add or remove one. Only the place of one that strikes near an agent follows where the agents are. This keeps a controlled experiment (the same seed with and without one intervention) down to the change you made.

Disease spreads between nearby agents, but not through a wall or across deep water. Each infection has a virulence that mutates as it spreads, and infected agents lose health. Survivors gain temporary immunity, and the immunity gene lowers the risk. `diseaseVirulence` scales both how contagious and how lethal disease is.

The exact coefficients are in the module headers and the exported tuning objects: `VITALS` (lifecycle), `UPKEEP` and `REPRO` (genetics), `SOCIAL_TUNING`, `DISEASE`, `DISASTER_TUNING`, and `REGROWTH_RATE` and `SEASON_GROWTH` (ecology).

## Architecture

```
src/
  main.ts          entry point: mounts the App (shows an error card if startup fails)
  sim/             deterministic simulation core: no DOM, runs headless in Node
    types.ts         shared contracts (SimState is plain data; typed arrays are base64-encoded on save)
    simulation.ts    orchestrator: tick loop, intervention queue and log, births/deaths, indexes, events, hash()
    rng.ts           seeded sfc32 PRNG; its state is saved in SimState (Math.random is never used)
    config.ts        DEFAULT_CONFIG and PARAM_SPECS (slider ranges and help text)
    constants.ts     terrain rules, SAVE_VERSION, LIMITS
    world.ts         procedural island generation and passable-tile search
    ecology.ts       clock, seasons, temperature, plant regrowth, soil fertility
    brain.ts         utility AI (think/act); steering.ts handles terrain-aware movement and route following
    pathfinding.ts   route planning: walkable regions and weighted A* across fords, round lakes and walls
    lifecycle.ts     vitals, growth, aging and death
    genetics.ts      genes → traits, upkeep, crossover, mutation, mating
    social.ts        relationships, combat, sharing, stockpiles, tribes, territory, roles
    tribeBooks.ts    the books of each tribe: births, deaths by cause, who killed whom, joining, splits, wars
    disasters.ts     droughts, blights, blooms, plagues, meteors, cold snaps
    disease.ts       infection, transmission, recovery and immunity
    interventions.ts every user or scenario action: validated, logged, explained
    stats.ts         sampled statistics and milestone events; chronicle.ts adds firsts and daily summaries
    presets.ts       the seven experiments
    persistence.ts   save files: serialize, validate, repair
    spatial.ts       uniform-grid spatial hash; names.ts generates names
  render/          Canvas 2D: camera, cached terrain and vegetation layer, overlays, agents and their motion between ticks, disaster effects, minimap
  ui/              app shell and frame loop, start screen, top bar, tools and their options, Layers menu, Settings, side panel (Overview, Creature, Events), population designer, charts;
                   tribefacts.ts and tribepage.ts (what there is to say about a tribe, and its page), namelinks.ts (names in a sentence as links);
                   history.ts (undo and restore points), keep.ts (worlds kept on the device), compare.ts and twin.ts (the comparison with an untouched copy, run in a worker), lab.ts, lab-data.ts and lab-run.ts (the experiment repeated in other worlds, run in workers), link.ts and share.ts (a run as a link)
                   history.ts (undo, restore points and the way to any moment), timeline.ts (the "Go back in time" panel), keep.ts (worlds kept on the device), compare.ts and twin.ts (the comparison with an untouched copy, run in a worker), lab.ts, lab-data.ts and lab-run.ts (the experiment repeated in other worlds, run in workers), link.ts and share.ts (a run as a link)
                   history.ts (undo, restore points and the way to any moment), timeline.ts (the "Go back in time" panel), moments.ts (when time stops by itself), keep.ts (worlds kept on the device), compare.ts and twin.ts (the comparison with an untouched copy, run in a worker), lab.ts, lab-data.ts and lab-run.ts (the experiment repeated in other worlds, run in workers), link.ts and share.ts (a run as a link)
                   history.ts (undo and restore points), keep.ts (worlds kept on the device), compare.ts and twin.ts (the comparison with an untouched copy, run in a worker), lab.ts, lab-data.ts and lab-run.ts (the experiment repeated in other worlds, run in workers), link.ts and share.ts (a run as a link)
                   moment.ts (the map on screen as a picture), life.ts (one creature), story-page.ts, story-draw.ts and story.css (the story of this world as a page, on paper and as a picture), story-data.ts, story-events.ts and story-base.ts (its sentences, chosen from the state)
tests/             vitest (node): a unit test per module plus smoke, determinism, invariants, long-run, perf, balance and spec tests
scripts/           QA helpers, the Playwright browser smoke test and UI audit, and the measuring of the experiments
release/           committed single-file build (artificial-life.html)
docs/              REQUIREMENTS.md, VERIFICATION.md, screenshot.png
```

The tick order in `simulation.ts` is fixed, for determinism:

1. scheduled scenario events, then replayed interventions, then queued user interventions
2. environment clock (day/night, seasons, temperature)
3. disasters
4. plant regrowth and fertility
5. spatial-hash rebuild
6. each agent in array order: think (when its cooldown expires), act, update vitals
7. disease
8. social systems (tribes, relationships, territory, roles)
9. flush deaths (compaction) and births (append)
10. statistics sampling
11. `tick++`

The UI changes the world only through `sim.enqueue(intervention)`. The intervention is applied, and recorded with its tick, at the start of the next tick; while the world is paused it is applied at once, and the clock stands still.

Derived indexes (`agentById`, `tribeById`, `lineageById` and the spatial hash) live on the `Simulation` object, outside `SimState`, and are rebuilt on load. `LIMITS` in `src/sim/constants.ts` caps every long-lived array: events, lineage, stat samples, tribes, the intervention log, and each agent's relationships, children, history and memories.

## Determinism, replays and save files

The same seed and the same interventions at the same ticks give the same simulation. Random disasters draw from a separate stream, so an intervention does not change which random disasters come (see [Disasters and disease](#disasters-and-disease)). `Simulation.hash()` fingerprints the state, and `tests/determinism.test.ts` checks it at several checkpoints.

Your interventions, parameter changes included, are recorded with their ticks in `state.interventionLog`. Replay my interventions recreates the run from the scenario and seed, then re-applies the log at the original ticks. A link to a run (`src/ui/link.ts`) holds the same log, packed with the browser's own `CompressionStream`; reading one is reading untrusted input, so it goes through the same checks as a save file and is refused as a whole when any part of it is damaged (`tests/link.test.ts`).

While a replay is still going on, a new replay also repeats what has not happened again yet, together with what you added meanwhile.

A save file is a JSON snapshot of `SimState`, tagged with `"format": "artificial-life-save"` and a `version` (`SAVE_VERSION`, now 2). Typed arrays are base64-encoded, and NaN and ±Infinity are tagged. Files of version 1 still load. The version also stands for the rules: a run that an older version started remembers it, and when you replay or restart it, the app says that the rules have changed since and that the run will go another way.

Loading treats the file as untrusted. The loader enforces a size limit, checks the format and version, then validates every field. Damaged values are repaired, and unusable files are rejected with a message that says why: not a save file, made by a newer version, too large (checked before the file is read), or damaged. A save whose list of creatures cannot be read is refused rather than loaded as an empty world. Creatures above the world's own population cap are kept, since lowering the cap only stops births; a file with more than any world can hold (2,000) loads the first ones, with a notice. Fields this version does not know are kept when they hold plain data. Before a load replaces a run in progress, the app keeps that run on the device; only when it cannot, it asks, and offers to save the current world first. The loader lists each repair (`deserializeState(json, { warnings })`). The app says in one notice that the world was loaded and, in plain words, what was damaged and repaired, and puts the full list in the browser console, so a damaged file never loads silently.

Undo, going back in time and the comparison use restore points: exact copies of `SimState`, both random streams included, taken before each of your actions and at the start of each day, and thinned out as the run gets longer (`src/ui/history.ts`). To reach any other moment, the world runs forward from the nearest copy with your recorded actions at their ticks, so it is the same world to the last bit. A restored copy goes through the same validation as a save file (`simFromClone` in `src/sim/persistence.ts`).

Saving, loading and continuing gives the same simulation as never saving, event log included. The save holds the epidemic and diplomacy bookkeeping, the interventions not yet applied, an unfinished "replay my interventions" and the brush stroke logged last, so that a save made while you paint goes on in the same log entry. `tests/save-*.test.ts`, `tests/determinism.test.ts`, `tests/persistence.test.ts` and `tests/lead-*.test.ts` cover this.

Replays are bit-exact within the same build and JavaScript engine. World generation uses only IEEE-exact arithmetic, but the simulation calls `Math.sin`, `Math.exp` and similar functions, which may round differently in the last bit on another engine. A replay can therefore drift slightly across browsers.

## Testing and verification

| Test | What it checks |
| --- | --- |
| `tests/<module>.test.ts` | unit tests for brain, genetics, lifecycle, ecology, social, disease, disasters, world, interventions, stats, persistence and presets |
| `tests/tribe-books.test.ts`, `tests/tribe-page.test.ts`, `tests/name-links.test.ts` | the books of a tribe balance at every look, its page adds up with them and says why a tribe ended, and a name leads to the right creature or tribe or stays plain text |
| `tests/designer-color.test.ts` | the color promised in the options of Add creatures is the one the new group gets |
| `tests/smoke.test.ts` | every preset runs 1,500 ticks without throwing or producing NaN |
| `tests/preset-dynamics.test.ts` | the two experiments with the longest story, at full length: Civilization Collapse booms below its cap, starves after the drought of day 9 and recovers (2 seeds); Garden of Eden reaches its cap with old age as the main cause of death, its dry season stops the births, and a baby boom follows |
| `tests/preset-promises.test.ts` | every other experiment does what its description says, with loose bounds on 2 seeds each: boom, crash and faster survivors; plundering raiders and a drought that empties their land; four peoples that hardly mix; a plague that reaches every island, kills some and leaves the rest more resistant; raiders who live from hunting |
| `tests/hunting.test.ts` | hunting follows one rule for everybody: no chase after a creature that would get away, tired hunters rest first, a blow costs stamina, and a kill feeds the killer |
| `tests/preset-dynamics.test.ts` | experiments do what they promise: Civilization Collapse booms below its cap, starves after the drought of day 9 and recovers; Garden of Eden reaches its cap with old age as the main cause of death |
| `tests/determinism.test.ts` | the same seed gives the same hashes and a different seed different ones; the intervention log replays; save, load and continue matches; no `Math.random` |
| `tests/invariants.test.ts` | 3,000 ticks per preset plus an intervention barrage, checked every 25 ticks: finite numbers, vitals in range, passable positions, unique ids, consistent indexes and tribe references, pruned relationships, world food and fertility ranges, the population cap and the log caps |
| `tests/longrun.test.ts`, `tests/longrun-2.test.ts` | 20,000 ticks on two presets, one per file so they run in parallel (shared checks in `tests/longrun-run.ts`): population, state arrays and retained heap all stay bounded |
| `tests/perf.bench.test.ts` | about 1,000 agents for 500 ticks; prints mean, p50 and p95 ms per tick and checks a generous budget on the mean CPU time per tick, so a busy machine does not fail it (the budget doubles when `CI` is set) |
| `tests/balance.report.test.ts` | informational: a per-day table for each preset (population, births, deaths by cause, tribes, generation, hunger, food, gene means). It takes several minutes and asserts almost nothing, so `npm test` skips it (`vitest.config.ts` excludes `*.report.test.ts`); run it with `npm run balance` |
| `tests/disaster-stream.test.ts` | random disasters have their own random stream: Survival of the Fittest with seed 42 gets the same random disasters with and without a drought on day 3, the stream is saved, and old saves without it still load deterministically |
| `tests/export.test.ts` | the CSV files: named columns with units, one row per stats sample or living creature, values that match the simulation, books that balance in every row, names that cannot run as formulas, and the same world run again from its settings and actions file |
| `tests/link.test.ts` | a link to a run: read back, it gives the same state hash at the same tick, settings and brush strokes included; damaged, oversized or hostile links are refused with a sentence and never throw anything else |
| `tests/story-data.test.ts` | the story of a world: over several experiments, a world that died out, one of a single day and one of sixty days, its events are chosen by weight and every number in its sentences matches the state |
| `tests/spec-requirements.test.ts` | the required features and presets exist, every intervention is explained, the offline build is self-contained, selection visibly shifts a gene, and this README matches the code |
| `tests/spec-docs-drift.test.ts` | what this README says about loading save files (repairs are made, listed and shown to the user) still matches the code |
| `tests/spec-doc-refs.test.ts` | `docs/REQUIREMENTS.md` cites code as a file plus symbol names, never line numbers, and every cited file and symbol still exists |
| `tests/core-*.test.ts` | core audit regressions: population accounting at the cap, exact replay (also through a save file), hostile interventions and save files, full-state hash, world generation per preset |
| `tests/behavior-*.test.ts` | behavior audit regressions: emergent conflict motives, raids, timid avoidance, reachability, deposit loops, grudges, diplomacy saturation, tribe sizes |
| `tests/creature-sense.test.ts` | what people notice first: newborns stay linked to their parents, the starving take the food next to them, the exhausted do not start fights, a battle has no flicker between fighting and fleeing, walls keep illness and blows out, and member counts are right at once after an edit while paused |
| `tests/creature-nights.test.ts` | in every experiment most creatures sleep from midnight until morning |
| `tests/eco-*.test.ts` | ecology audit regressions: spatial cold snaps, regrowth from grazed land, the breeding range gate, seasonal stability, stats records |
| `tests/ui-*.test.ts` | UI logic: brush previews match applied radii, day labels match the clock, contrast tokens, the Overview tab's sentences match the simulation state, the marks on the charts match what happened, the charts name their first and last day at every length of a run and end at this very moment, and the accessibility helpers (roving focus keys, throttled event announcements, chart text alternatives) |
| `tests/ui-*.test.ts` | UI logic: which tribe is yours, its place and the causes in the news about it, brush previews match applied radii, day labels match the clock, contrast tokens, the Overview tab's sentences match the simulation state, the marks on the charts match what happened, and the accessibility helpers (roving focus keys, throttled event announcements, chart text alternatives) |
| `tests/motion.test.ts` | the glide between two ticks: every creature is drawn on the way from its last place to its present one, and jumps where it should (newborns, long moves, another world, a gap in the ticks); the world and its state hash stay untouched |
| `tests/redraw.test.ts` | when the map is drawn, on a counting stand-in for the canvas: an edit made while paused shows at once, a world that stands still is drawn once a second only, the light stays even when asked to, and a new season's colors appear on the whole screen together |
| `tests/lead-*.test.ts` | save/load continuity: mid-replay saves, pending interventions, diplomacy and epidemic event logs |
| `tests/save-*.test.ts`, `tests/inputs-load.test.ts` | nothing is lost by saving: in every experiment the whole state, field by field, is the same after a save file, a restore point and a world kept in the browser, and still the same 150 ticks later, also in the middle of a replay or a brush stroke; a file that version 1 of the format wrote still loads; damaged and hostile files are repaired or refused in plain words, and what was loaded then runs |
| `tests/ui-replay.test.ts` | what Replay my interventions repeats, how many actions that is, and the notice after loading |
| `tests/timeline.test.ts`, `tests/moments.test.ts` | going to any moment of a run gives the exact world, with actions in between, and the run goes on as it did; what stops time for whom, each thing once, and a world in which time stopped is the same world |
| `tests/history.test.ts`, `tests/compare.test.ts`, `tests/lab.test.ts` | Undo and going back give the exact world, the comparison with a world without your action, and the experiment repeated in other worlds with its statistics |
| `tests/stats-history.test.ts`, `tests/export-values.test.ts` | thinning old statistics loses no birth or death, epidemics are counted, and every number and name in the two CSVs is the one in the state |
| `tests/events-signal.test.ts`, `tests/story*.test.ts`, `tests/lifelog.test.ts` | the event log and the life stories: one entry for a brush stroke, true numbers when a disaster or a plague ends, and what is kept about the dead |
| `tests/chronicle.test.ts`, `tests/change.test.ts` | what the event log tells about the days and about evolution: daily numbers that add up, each size and each fall told once, and a change in the genes only when chance or another mix of tribes does not explain it |
| `tests/life-marks.test.ts`, `tests/spatial.test.ts` | the marks for births, deaths and fights on the map; the quick lookup of creatures by place finds the same ones as a plain list |
| `tests/camp-labels.test.ts`, `tests/disaster-fx.test.ts`, `tests/map-colors.test.ts`, `tests/motion.test.ts`, `tests/pick.test.ts`, `tests/redraw.test.ts`, `tests/tribe-palette.test.ts`, `tests/names.test.ts` | the map: places for tribe names, disaster marks, colors that stay apart for color-blind viewers, gliding between ticks, which creature a click means, edits shown while paused; and names without blocked words |
| `tests/ci-parts.test.ts` | the parts into which CI splits the tests hold every test file exactly once |
| `tests/sim-robustness.test.ts` | edge cases: a scheduled event's repeat must be a whole number of ticks (as in save files), at most 64 living tribes, territory for tribe ids past 32,767 (and older saves with 16-bit territory still load), random disasters never centred on an agent that died this tick |
| `tests/agent-shape.test.ts` | performance guard: live, routed, migrating and loaded agents all share createAgent's fast V8 hidden class (needs `--allow-natives-syntax`, set in `vitest.config.ts`) |
| `tests/tribe-books.test.ts` | the books of each tribe against recounts of the world in a small warlike run, how a tribe ended, old and damaged saves, and that a run without the books is the same run |
| `tests/story-tribes.test.ts`, `tests/story-user.test.ts`, `tests/story-ends.test.ts` | the event log tells the truth, each thing once: wars and their causes, splits, how tribes, disasters and plagues ended, records, founders, first meetings and famines; your own actions with their real numbers, healing that cures, and the world's own disasters going on whatever you start; and a saved run tells the same as one that went on |
| `tests/raid-*.test.ts` | raids and old rivalries: raid treks hold through the night and turn for home when the raid is over, raids are valued by walking distance, children stay home and raiders do not court, old rivalries cool slowly and pass to daughter tribes, raiders neither drag their camp nor split off, and raid treks and rivalries are saved, repaired on load and covered by `hash()`. In Two Civilizations with seed 42 the peoples start at war, raiders cross the river at least 10 times within 12 days (the first within 3 days), plunder the foragers at least 3 times and both peoples survive, and a save taken mid-raid continues identically |
| `tests/route-planning.test.ts` | route planning: regions, A* through the only ford (every leg walkable), unreachable goals, the per-tick budget, crossing to the far bank, re-planning after a ford is painted over, thin walls near the goal, diagonal walls, a maze crossed with partial routes, starving migrants trekking to a lush far bank on 3 seeds (12 of 12 cross on each, 0 without routing), routes kept through land-to-land repaints, one agent shape, routes in saves, Plague Island routing |
| `scripts/ui-audit.mjs` | Playwright: drives the built app like a user, from the start screen through the top bar, every tool and its options, whole-map disasters, Layers, zoom, the hover card, the keyboard, the Overview, Creature and Events tabs, Settings, save and load, and notices, and asserts a real effect for each control. It also checks the layout at 1280×720, 1440×900 and 1920×1080, text contrast, the design rules (no gradients, glass, blur, glows or all-caps text, on the page or on the map) and the frame rate with about 1000 agents |
| `scripts/measure-presets.mjs` | runs every experiment at the same time and prints one Markdown table for `docs/VERIFICATION.md`: the population after 6 and 12 days, its peak and the lowest point after it, whether the cap was reached, tribes, deaths by cause and the genes that changed, with the seeds, days and commit it used. `npm run measure -- --seeds 42,7 --days 30 --only fittest,two-civs` changes what is measured |
| `scripts/browser-smoke.mjs` | loads `dist/index.html` (or `--file`, `--url`) in headless Chromium, picks Two Civilizations on the start screen, starts it, opens a creature in the Creature tab and saves a 1440×900 screenshot to `docs/screenshot.png`, then tries the transport controls and a few shortcuts. It fails on console or page errors, failed requests, a blank map, a world that runs before Start, or a run that does not start |

Vitest hides the console output of passing tests. Add `--silent=false` to see the reports:

```bash
npm run balance                                                            # balancing table (already --silent=false)
AL_BALANCE_DAYS=20 AL_BALANCE_SCENARIO=eden AL_SEED=7 npm run balance
npm run bench                                                              # perf numbers (already --silent=false)
AL_LONGRUN_TICKS=5000 npx vitest run tests/longrun.test.ts --silent=false  # quicker long run
```

The environment knobs are `AL_INVARIANT_TICKS`, `AL_LONGRUN_TICKS`, `AL_LONGRUN_HEAP_MB`, `AL_PERF_BUDGET_MS`, `AL_TIME_SCALE` (the factor applied to time budgets; default 1, or 2 when `CI` is set), `AL_BALANCE_DAYS`, `AL_BALANCE_SCENARIO` and `AL_SEED`.

The browser scripts use Playwright, a dev dependency pinned to an exact version. Install its Chromium once with `npx playwright install chromium`; a global install reachable through `NODE_PATH` also works. The smoke test accepts `--url <url>`, `--file <html>`, `--wait <ms>`, `--out <png>`, `--scale <n>` and `--no-screenshot`. The UI audit accepts `--url`, `--file`, `--only <regex>`, `--groups <regex>`, `--part <k>/<n>`, `--shots <dir>` and `--no-perf`; when no check matches, it fails.

Recorded results are in [`docs/VERIFICATION.md`](docs/VERIFICATION.md).

### CI and deployment

`.github/workflows/ci.yml` runs its jobs at the same time:

- `test`: `npm test`, in four parts on four machines. `tests/parts.ts` deals the test files out so that every part takes about as long, and `tests/ci-parts.test.ts` checks that every file is in exactly one part. To run one part alone: `npm test -- --shard=2/4`.
- `build`: the typecheck and the build, then a check that `release/artificial-life.html` is byte-identical to the fresh `dist/index.html` (the build is reproducible, so run `npm run release` and commit the file whenever the app changes). It uploads `dist/index.html` as a build artifact.
- `browser`: installs Chromium for Playwright (cached between runs), builds, and runs `npm run smoke:browser` and `npm run audit:ui -- --no-perf` against the build. The audit runs in two parts on two machines (`--part 1/2` and `--part 2/2`). The screenshots are uploaded as artifacts.

CI runs on pushes to every branch except `main` and on pull requests from forks (a pull request from a branch of this repository is already checked by the push).

`.github/workflows/pages.yml` runs on every push to `main` (or when started manually). Its `ci` job calls `ci.yml`, and its `deploy` job deploys `dist/` to GitHub Pages only after every CI job has passed. Only the `deploy` job gets the `pages` and `id-token` write permissions. Every action in both workflows is pinned to a full commit SHA, with the release in a comment.

The site shows `main` and nothing else. `main` is not the repository's default branch today, so merging a pull request into the default branch does not change the site: to publish, push the same commit to `main` too. If a deploy fails in its `deploy` job, check that the repository's Pages source is set to GitHub Actions, and that the `github-pages` environment allows `main` to deploy. In a copy (fork) of the repository the checks run and the `deploy` job is skipped.

## Limitations

- Population is capped: the default is 1,000 living agents, adjustable from 50 to 2,000. The simulation is single-threaded and grid-based (2D, with tiles 8 world units wide), so the cap keeps the frame rate up.
- Agents decide with hand-tuned utility functions over their needs and genes. There is no learning neural network, and "culture" is limited to relationships, tribes, roles and practiced skills.
- Plant food is the only resource. Exchange means gifts between agents and a shared tribe stockpile; there is no trade between different goods.
- Statistics are sampled every 30 ticks. From day 61 on, neighboring rows of old history are merged to save space, the shortest first; counts of births and deaths are added up, so none is lost. The first row, which every "since day 1" compares with, and the newest 15 days are never merged. The lineage registry holds at most 6,000 records; when it is full, the oldest dead ancestors are dropped first, so very deep family trees are cut short.
- The full life story is kept for 1,500 dead creatures, the latest first and one day longer for every child they had, and always for your favorites, their parents and their children. Of anyone else only the lineage record remains: birth, death, parents and children.
- The intervention log keeps only the latest 5,000 interventions. Drag-painting records a stamp about every 40 ms, so after a long editing session the earliest interventions are dropped and Replay my interventions is no longer exact. The app warns when you replay a log that has lost entries.
- Routes are planned only to places, so agents do not chase moving adults across water. Searches are capped per tick, so in a pile-up an agent may wait a few ticks for its route, walking on while the way ahead is open (one long-refused agent per tick may overdraw the budget). A very large dead-end pocket, such as a cup of walls open only on the far side, can defeat the capped search; the agent then gives up on that goal for a while instead of searching forever. Agents do not avoid each other or queue at a crowded ford.
- Wars between neighboring warlike tribes cool only slowly, and within a 12-day run they rarely end in a formal peace.
- Garden of Eden is limited by the population cap on purpose, since its land could feed many times the cap. Births continue at the cap, replacing deaths, except in its dry seasons, when the crowd shrinks for a few days. The other experiments are limited by food, winters, disease and fighting, and stay below their caps (see the 2026-12-17 preset rebalance in `docs/VERIFICATION.md`).
- A save file from a newer save-format version is rejected with a readable error.
- Replays can drift slightly across browsers (see [Determinism, replays and save files](#determinism-replays-and-save-files)).
