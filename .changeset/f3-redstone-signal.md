---
'@nerima-games/mc-host-web': patch
---

F3 shows the redstone signal level of the block you look at, and the output level of a comparator. The read-only QA operation `redstone.powerAt` returns the same level for any cell of the current dimension.

Update mx-redstone to 0.8.0. Lamps now turn off, and dispensers and droppers now fire, two redstone ticks after their input changes. A short pulse into a repeater lasts at least as long as the repeater's delay, and a burned-out torch lights again.
