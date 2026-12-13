// Incluso in tutto SameBoy: ogni chiamata a time() passa da pl_time(),
// così online l'orologio del gioco segue i frame emulati ed è identico sui due telefoni.
#pragma once
#include <time.h>
time_t pl_time(time_t *t);
#define time(t) pl_time(t)
