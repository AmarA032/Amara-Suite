"""Eğlence oyunlarının saf mantığı (Qt yok, arayüzden ayrı test edilir): kura çarkı, mayın tarlası, yılan.

Rastgelelik SystemRandom: çark kurası tahmin edilemesin (kura çekmek için kullanılıyor).
"""
import random

_rng = random.SystemRandom()


# =========================================================================================== çark
def wheel_index(rotation: float, n: int) -> int:
    """İbre tepede (0°). Dilim k, dönüş R iken saat yönünde [R + k·s, R + (k+1)·s) aralığında: ibrenin
    altındaki dilim."""
    if n <= 0:
        return -1
    s = 360.0 / n
    return int(((-rotation) % 360.0) // s) % n


def wheel_target(rotation: float, n: int, winner: int, turns: int = 5, rng=None) -> float:
    """Çarkın winner dilimiyle duracağı son dönüş açısı: en az 'turns' tam tur, ibre dilimin kenarına değil
    içine (%15-%85) denk gelir."""
    rng = rng or _rng
    s = 360.0 / n
    f = 0.15 + 0.70 * rng.random()
    want = (-(winner + f) * s) % 360.0             # son açı (mod 360)
    delta = (want - rotation) % 360.0
    return rotation + turns * 360.0 + delta


def wheel_pick(n: int, rng=None) -> int:
    return (rng or _rng).randrange(n)


# =========================================================================================== mayın tarlası
LEVELS = {"easy": (9, 9, 10), "medium": (16, 16, 40), "hard": (30, 16, 99)}
W_RANGE, H_RANGE = (5, 40), (5, 24)
HIDDEN, OPEN, FLAG = 0, 1, 2


def max_mines(w: int, h: int) -> int:
    """İlk tıklanan kare ve çevresi (en çok 9 kare) hep boş kalabilsin."""
    return max(1, w * h - 9)


class Mines:
    def __init__(self, w: int, h: int, n: int, rng=None):
        self.w = max(W_RANGE[0], min(W_RANGE[1], int(w)))
        self.h = max(H_RANGE[0], min(H_RANGE[1], int(h)))
        self.n = max(1, min(int(n), max_mines(self.w, self.h)))
        self.rng = rng or _rng
        size = self.w * self.h
        self.mine = [False] * size
        self.count = [0] * size
        self.state = [HIDDEN] * size
        self.placed = False
        self.over = False
        self.won = False
        self.exploded = None
        self.opened = 0
        self.flags = 0

    # ------------------------------------------------------------------ yardımcılar
    def idx(self, x: int, y: int) -> int:
        return y * self.w + x

    def xy(self, i: int) -> tuple[int, int]:
        return i % self.w, i // self.w

    def neighbors(self, i: int) -> list[int]:
        x, y = self.xy(i)
        out = []
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if (dx or dy) and 0 <= x + dx < self.w and 0 <= y + dy < self.h:
                    out.append((y + dy) * self.w + x + dx)
        return out

    @property
    def mines_left(self) -> int:
        return self.n - self.flags

    def _place(self, safe: int):
        """Mayınları ilk tıklamadan sonra yerleştir: tıklanan kare (sığarsa çevresi de) boş kalır."""
        keep = {safe, *self.neighbors(safe)}
        cells = [i for i in range(self.w * self.h) if i not in keep]
        if len(cells) < self.n:
            cells = [i for i in range(self.w * self.h) if i != safe]
        for i in self.rng.sample(cells, self.n):
            self.mine[i] = True
        for i in range(self.w * self.h):
            self.count[i] = sum(self.mine[j] for j in self.neighbors(i))
        self.placed = True

    # ------------------------------------------------------------------ hamleler
    def reveal(self, i: int) -> list[int]:
        """Kareyi aç. Açılan kareleri açılış sırasıyla verir (boş alanlar dalga gibi yayılır).
        Mayınsa oyun biter: [i]."""
        if self.over or self.state[i] != HIDDEN:
            return []
        if not self.placed:
            self._place(i)
        if self.mine[i]:
            self.state[i] = OPEN
            self.over, self.exploded = True, i
            return [i]
        opened, queue, seen = [], [i], {i}
        while queue:
            j = queue.pop(0)
            if self.state[j] != HIDDEN:
                continue
            self.state[j] = OPEN
            self.opened += 1
            opened.append(j)
            if self.count[j] == 0:
                for k in self.neighbors(j):
                    if k not in seen and self.state[k] == HIDDEN and not self.mine[k]:
                        seen.add(k)
                        queue.append(k)
        self._check_win()
        return opened

    def toggle_flag(self, i: int) -> bool:
        if self.over or self.state[i] == OPEN:
            return False
        if self.state[i] == FLAG:
            self.state[i] = HIDDEN
            self.flags -= 1
        else:
            self.state[i] = FLAG
            self.flags += 1
        return True

    def chord(self, i: int) -> list[int]:
        """Açık bir sayıya tıklandı: çevresindeki bayrak sayısı tutuyorsa bayraksız komşuların hepsini aç."""
        if self.over or self.state[i] != OPEN or self.count[i] == 0:
            return []
        nb = self.neighbors(i)
        if sum(self.state[j] == FLAG for j in nb) != self.count[i]:
            return []
        out = []
        for j in nb:
            if self.state[j] == HIDDEN:
                out += self.reveal(j)
                if self.over and not self.won:
                    break
        return out

    def _check_win(self):
        if self.opened == self.w * self.h - self.n:
            self.over = self.won = True
            for i in range(self.w * self.h):      # kalan mayınlara bayrak dik
                if self.mine[i] and self.state[i] != FLAG:
                    self.state[i] = FLAG
                    self.flags += 1


# =========================================================================================== yılan
SNAKE_W, SNAKE_H = 24, 16
DIRS = {"up": (0, -1), "down": (0, 1), "left": (-1, 0), "right": (1, 0)}


class Snake:
    def __init__(self, w: int = SNAKE_W, h: int = SNAKE_H, walls: bool = True, rng=None):
        self.w, self.h, self.walls = w, h, walls
        self.rng = rng or _rng
        cx, cy = w // 2 - 2, h // 2
        self.body = [(cx, cy), (cx - 1, cy), (cx - 2, cy)]      # baş önde
        self.prev = list(self.body)                               # bir önceki adımdaki gövde (akıcı çizim için)
        self.dir = (1, 0)
        self.queue = []
        self.alive = True
        self.won = False
        self.score = 0
        self.food = self._spawn()

    def _spawn(self):
        taken = set(self.body)
        free = [(x, y) for y in range(self.h) for x in range(self.w) if (x, y) not in taken]
        return self.rng.choice(free) if free else None

    def turn(self, d: tuple[int, int]):
        """Yön değiştir. Bir adımda iki hızlı dönüş (ör. yukarı + sol) sıraya alınır; geri dönüş yok sayılır."""
        last = self.queue[-1] if self.queue else self.dir
        if d == last or (d[0] == -last[0] and d[1] == -last[1]):
            return
        if len(self.queue) < 2:
            self.queue.append(d)

    def step(self) -> str:
        """Bir kare ilerle: 'move' | 'eat' | 'dead' | 'won'."""
        if not self.alive:
            return "dead"
        if self.queue:
            self.dir = self.queue.pop(0)
        hx, hy = self.body[0]
        nx, ny = hx + self.dir[0], hy + self.dir[1]
        if self.walls:
            if not (0 <= nx < self.w and 0 <= ny < self.h):
                self.alive = False
                return "dead"
        else:
            nx, ny = nx % self.w, ny % self.h
        ate = (nx, ny) == self.food
        rest = self.body if ate else self.body[:-1]           # kuyruk aynı adımda çekildiği için oraya girilebilir
        if (nx, ny) in rest:
            self.alive = False
            return "dead"
        self.prev = list(self.body)
        self.body = [(nx, ny)] + rest
        if not ate:
            return "move"
        self.score += 1
        self.food = self._spawn()
        if self.food is None:
            self.alive, self.won = False, True
            return "won"
        return "eat"
