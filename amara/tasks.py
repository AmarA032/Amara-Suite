"""Tüm sayfaların işlerini tek yerde toplayan görev merkezi.

Page.run_job her işi buraya kaydeder. Görevler paneli (widgets/taskpanel.py) ve Windows görev çubuğundaki
ilerleme (taskbar.py) bu merkezi dinler; sayfalar birbirinden habersiz kalır.
"""
import time
from pathlib import Path

from PySide6.QtCore import QObject, Signal

MAX_KEEP = 40


class Task:
    __slots__ = ("id", "pid", "name", "job", "progress", "state", "msg", "out", "started", "ended")

    def __init__(self, tid, pid, name, job):
        self.id, self.pid, self.name, self.job = tid, pid, name, job
        self.progress = 0           # 0-100, -1 = belirsiz
        self.state = "running"      # running | done | failed | cancelled
        self.msg = self.out = ""
        self.started = time.time()
        self.ended = 0.0

    def eta(self) -> float | None:
        """Kalan süre tahmini (sn); %3'ten önce ya da belirsizken None."""
        if self.state != "running" or self.progress < 3:
            return None
        spent = time.time() - self.started
        return spent * (100 - self.progress) / self.progress

    def cancel(self):
        try:
            if self.job is not None and self.job.isRunning():
                self.job.cancel()
        except RuntimeError:
            pass


def job_label(job) -> str:
    """İşin üzerinde çalıştığı şeyin kısa adı (dosya adı, dosya sayısı ya da bağlantı)."""
    from .i18n import t

    for attr in ("src", "path", "source"):
        v = getattr(job, attr, None)
        if v:
            return Path(str(v)).name
    files = getattr(job, "files", None)
    if files:
        return Path(str(files[0])).name if len(files) == 1 else t("files.selected", n=len(files))
    url = getattr(job, "url", "")
    return str(url)[:60] if url else ""


class TaskCenter(QObject):
    changed = Signal()
    finished = Signal(object)       # Task

    def __init__(self):
        super().__init__()
        self.tasks: list[Task] = []
        self._next = 1

    def add(self, job, pid: str) -> Task:
        task = Task(self._next, pid, job_label(job), job)
        self._next += 1
        self.tasks.append(task)
        job.progress.connect(lambda v, tk=task: self._progress(tk, v))
        job.done.connect(lambda ok, msg, out, tk=task: self._done(tk, ok, msg, out))
        self._trim()
        self.changed.emit()
        return task

    def _progress(self, task, v):
        if task.state == "running" and task.progress != v:
            task.progress = int(v)
            self.changed.emit()

    def _done(self, task, ok, msg, out):
        from .i18n import t

        task.ended = time.time()
        task.msg, task.out = msg, out
        if ok:
            task.state, task.progress = "done", 100
        else:
            task.state = "cancelled" if msg == t("job.cancelled") else "failed"
        task.job = None             # iş nesnesi silinecek; referans tutma
        self.changed.emit()
        self.finished.emit(task)

    def _trim(self):
        done = [tk for tk in self.tasks if tk.state != "running"]
        while len(self.tasks) > MAX_KEEP and done:
            self.tasks.remove(done.pop(0))

    def running(self) -> list[Task]:
        return [tk for tk in self.tasks if tk.state == "running"]

    def overall(self) -> int | None:
        """Çalışanların ortalama ilerlemesi; hiçbiri yoksa None, biri belirsizse -1."""
        run = self.running()
        if not run:
            return None
        if any(tk.progress < 0 for tk in run):
            return -1
        return int(sum(tk.progress for tk in run) / len(run))

    def clear_finished(self):
        self.tasks = self.running()
        self.changed.emit()


center = TaskCenter()
