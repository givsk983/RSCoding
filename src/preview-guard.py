# 和 preview-guard.cjs 做的是同一件事，给 Python 的程序用。Python 启动时会自己先加载叫 sitecustomize 的文件（PYTHONPATH 指着它所在的文件夹）。
# 沙盒不给网络，所以把“监听 5000 端口”换成临时文件夹里一条叫 5000 的管道，渐识渐行再把网页转接出来。
# 这里只是让程序照常能跑，不负责拦人：绕开它的，会被沙盒拦住。
import os
import sys


def _guard(folder):
    import errno
    import socket

    Real = socket.socket
    TCP = (socket.AF_INET, socket.AF_INET6)
    LOCAL = {"", "localhost", "127.0.0.1", "::1", "0.0.0.0", "::", "::ffff:127.0.0.1"}

    def pipe_of(port):
        return os.path.join(folder, str(port))

    def clear_stale(pipe):
        """上一个程序没收拾就断了的话，管道会留在那里，占着位置。"""
        try:
            with open(pipe + ".pid") as note:
                os.kill(int(note.read()), 0)
        except (OSError, ValueError):
            try:
                os.unlink(pipe)
            except OSError:
                pass

    class Socket(Real):
        # _was：程序以为它是哪一种；_mine、_peer：程序以为自己和对方各在用哪个端口。换成了管道才有。
        __slots__ = ("_was", "_mine", "_peer")

        def __init__(self, family=-1, type=-1, proto=-1, fileno=None):
            self._was = self._mine = self._peer = None
            if fileno is None or isinstance(fileno, bytes):
                return super().__init__(family, type, proto, fileno)
            # 接手一个已经开着的（例如改了代码自动重开时，父程序交过来的）：它可能已经换成了管道。
            probe = Real(fileno=fileno)
            try:
                real, name = probe.family, probe.getsockname() if probe.family == socket.AF_UNIX else ""
            finally:
                probe.detach()
            if real != socket.AF_UNIX:
                return super().__init__(family, type, proto, fileno)
            super().__init__(socket.AF_UNIX, type, 0 if family in TCP else proto, fileno)
            here, port = os.path.split(name) if isinstance(name, str) else ("", "")
            if port.isdigit() and os.path.realpath(here) == os.path.realpath(folder):
                self._was, self._mine = family if family in TCP else socket.AF_INET, ("127.0.0.1", int(port))
            elif family in TCP:
                self._was = family

        def _swap(self):
            """换成管道，编号不变，程序看不出来。"""
            was, timeout = self.family, self.gettimeout()
            fresh = Real(socket.AF_UNIX, socket.SOCK_STREAM)
            os.dup2(fresh.fileno(), self.fileno(), self.get_inheritable())
            fresh.close()
            super().__init__(socket.AF_UNIX, socket.SOCK_STREAM, 0, self.detach())
            self.settimeout(timeout)
            self._was = was

        def _is_tcp(self):
            return self.family in TCP and self.type == socket.SOCK_STREAM

        @property
        def family(self):
            return self._was or super().family

        # ---------- 监听 ----------

        def bind(self, address):
            if not self._is_tcp():
                return super().bind(address)
            port = int(address[1])
            while not port or (not address[1] and os.path.exists(pipe_of(port))):
                port = 20000 + int.from_bytes(os.urandom(2), "big") % 20000
            if not self._was:
                self._swap()
            clear_stale(pipe_of(port))
            super().bind(pipe_of(port))
            self._mine = ("127.0.0.1", port)
            with open(pipe_of(port) + ".pid", "w") as note:
                note.write(str(os.getpid()))

        def accept(self):
            if not self._mine:
                return super().accept()
            number, _ = self._accept()
            visitor = Socket(self._was, socket.SOCK_STREAM, 0, number)
            visitor._was, visitor._mine, visitor._peer = self._was, self._mine, ("127.0.0.1", 40000 + number % 20000)
            if socket.getdefaulttimeout() is None and self.gettimeout():
                visitor.setblocking(True)
            return visitor, visitor.getpeername()

        # ---------- 连接同一份副本里的其他程序 ----------

        def connect(self, address):
            # 上网要连渐识渐行的转接（见 gate.ts），那个端口是真的，不换。
            if not self._is_tcp() or address[0] not in LOCAL or str(address[1]) == os.environ.get("JIANSHI_GATE"):
                return super().connect(address)
            pipe = pipe_of(int(address[1]))
            if not os.path.exists(pipe):  # 那边没有程序在听，照平时的样子报错
                raise ConnectionRefusedError(errno.ECONNREFUSED, os.strerror(errno.ECONNREFUSED))
            if not self._was:
                self._swap()
            self._peer = ("127.0.0.1", int(address[1]))
            return super().connect(pipe)

        def connect_ex(self, address):
            try:
                self.connect(address)
                return 0
            except OSError as error:
                if error.errno is None:
                    raise
                return error.errno

        # ---------- 问起来，都照原来的样子回答 ----------

        def _tell(self, address):
            return address + (0, 0) if self._was == socket.AF_INET6 else address

        def getsockname(self):
            return self._tell(self._mine or ("127.0.0.1", 40000 + self.fileno() % 20000)) if self._was else super().getsockname()

        def getpeername(self):
            return self._tell(self._peer) if self._peer else super().getpeername()

        def setsockopt(self, level, *rest):
            if self._was and level != socket.SOL_SOCKET:  # 只有真的网络才有的设置，管道不认，当作设好了
                return None
            return super().setsockopt(level, *rest)

        def getsockopt(self, level, *rest):
            if self._was and level != socket.SOL_SOCKET:
                return b"\0" * rest[1] if len(rest) > 1 else 0
            return super().getsockopt(level, *rest)

    Socket.__name__ = Socket.__qualname__ = "socket"
    socket.socket = socket.SocketType = Socket
    # uvloop 不用上面这些，自己直接找系统要端口。当作没有装，用它的程序会换回 Python 自带的。
    sys.modules["uvloop"] = None
    # 看文件有没有变化：系统的这个服务没有放开。当作没有，watchdog 会换一种办法。
    sys.modules["watchdog.observers.fsevents"] = None


def _next(here):
    """有的 Python 自己也带着一个 sitecustomize，被这个挡住了，接着加载它。"""
    path = sys.path[:]
    me = sys.modules.pop("sitecustomize", None)
    sys.path[:] = [one for one in path if os.path.realpath(one or ".") != here]
    try:
        import sitecustomize  # noqa: F401
    except ImportError:
        pass
    finally:
        sys.path[:] = path
        if me:
            sys.modules["sitecustomize"] = me


if os.environ.get("JIANSHI_PORTS"):
    _guard(os.environ["JIANSHI_PORTS"])
_next(os.path.dirname(os.path.realpath(__file__)))
