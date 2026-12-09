from __future__ import annotations

import random
import time
from dataclasses import dataclass, field
from typing import Callable


Sleep = Callable[[float], None]


@dataclass
class HumanPacer:
    """Small, testable pacing layer for actions that should not look scripted."""

    live: bool = True
    rng: random.Random = field(default_factory=random.Random)
    sleep: Sleep = time.sleep

    def pause_between(self, low_ms: int, high_ms: int, minimum_ms: int = 0) -> float:
        low = max(int(low_ms), int(minimum_ms))
        high = max(int(high_ms), low)
        seconds = self.rng.randint(low, high) / 1000.0
        if seconds > 0:
            self.sleep(seconds)
        return seconds

    def opened_chat(self) -> float:
        low, high = (900, 1800) if self.live else (80, 160)
        return self.pause_between(low, high, minimum_ms=600 if self.live else 0)

    def before_item(self, index: int) -> float:
        if self.live:
            low, high = (450, 1000) if index else (700, 1400)
        else:
            low, high = (30, 80)
        return self.pause_between(low, high)

    def after_item(self) -> float:
        low, high = (350, 900) if self.live else (20, 60)
        return self.pause_between(low, high)
