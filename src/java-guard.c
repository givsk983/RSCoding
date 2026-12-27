// 和 preview-guard.cjs 做的是同一件事，给 Java 的程序用（Gradle 打包安卓 app 时，一启动就要在本机开端口）。
// 沙盒不给网络，所以把“监听 3000 端口”换成临时文件夹里一条叫 3000 的管道，同一份副本里的程序互相连得上，外面的连不上。
// Java 启动时先加载它（DYLD_INSERT_LIBRARIES，见 java.ts），它启动的别的 Java 程序也一样。
// 这里只是让程序照常能跑，不负责拦人：绕开它的，会被沙盒拦住。
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

/** 把系统的 name 换成这里的 my_name。这个文件里自己调用的，还是系统的。 */
#define HOOK(name) \
  __attribute__((used, section("__DATA,__interpose"))) static struct { const void *mine, *real; } hook_##name = { (void *)my_##name, (void *)name };
#define MAX 65536

/** 哪些已经换成了管道，程序以为自己和对方各在用哪个端口。 */
static struct { char on; int family, mine, peer; } swapped[MAX];
#define ON(fd) ((fd) >= 0 && (fd) < MAX && swapped[fd].on)

static const char *folder(void) { return getenv("JIANSHI_PORTS"); }

/** 不是网络地址时是 -1。 */
static int portOf(const struct sockaddr *to) {
  if (to && to->sa_family == AF_INET) return ntohs(((const struct sockaddr_in *)to)->sin_port);
  if (to && to->sa_family == AF_INET6) return ntohs(((const struct sockaddr_in6 *)to)->sin6_port);
  return -1;
}
static int isLocal(const struct sockaddr *to) {
  if (to->sa_family == AF_INET) {
    uint32_t address = ntohl(((const struct sockaddr_in *)to)->sin_addr.s_addr);
    return !address || address >> 24 == 127;
  }
  const struct in6_addr *address = &((const struct sockaddr_in6 *)to)->sin6_addr;
  if (IN6_IS_ADDR_V4MAPPED(address)) return address->s6_addr[12] == 127 || !(address->s6_addr[12] | address->s6_addr[13] | address->s6_addr[14] | address->s6_addr[15]);
  return IN6_IS_ADDR_LOOPBACK(address) || IN6_IS_ADDR_UNSPECIFIED(address);
}

/** 告诉程序，地址是 127.0.0.1 的这个端口。 */
static void tell(int family, int port, struct sockaddr *to, socklen_t *size) {
  struct sockaddr_storage all = {0};
  if (family == AF_INET6) {
    struct sockaddr_in6 *one = (void *)&all;
    *one = (struct sockaddr_in6){ .sin6_len = sizeof *one, .sin6_family = AF_INET6, .sin6_port = htons(port) };
    one->sin6_addr.s6_addr[10] = one->sin6_addr.s6_addr[11] = 0xff;
    one->sin6_addr.s6_addr[12] = 127;
    one->sin6_addr.s6_addr[15] = 1;
  } else {
    struct sockaddr_in *one = (void *)&all;
    *one = (struct sockaddr_in){ .sin_len = sizeof *one, .sin_family = AF_INET, .sin_port = htons(port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
  }
  if (!to || !size) return;
  memcpy(to, &all, *size < all.ss_len ? *size : all.ss_len);
  *size = all.ss_len;
}

static int typeOf(int fd) {
  int type = 0;
  socklen_t size = sizeof type;
  return getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &size) ? -1 : type;
}
/** 这个端口的管道放在哪里。TCP 的名字和 preview-guard.cjs 一样，所以和 Node 的程序也通；UDP 的前面加 u。 */
static struct sockaddr_un pipeOf(int port, int type) {
  struct sockaddr_un pipe = { .sun_family = AF_UNIX };
  snprintf(pipe.sun_path, sizeof pipe.sun_path, "%s/%s%d", folder(), type == SOCK_DGRAM ? "u" : "", port);
  pipe.sun_len = SUN_LEN(&pipe);
  return pipe;
}
/** 换成管道，编号不变，程序看不出来。 */
static int swap(int fd, int family, int type) {
  int flags = fcntl(fd, F_GETFL), own = fcntl(fd, F_GETFD), fresh = socket(AF_UNIX, type, 0), room = 262144;
  if (fresh < 0) return -1;
  int done = dup2(fresh, fd);
  close(fresh);
  if (done < 0) return -1;
  fcntl(fd, F_SETFL, flags);
  fcntl(fd, F_SETFD, own);
  setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &room, sizeof room);
  setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &room, sizeof room);
  swapped[fd].on = 1;
  swapped[fd].family = family;
  swapped[fd].mine = swapped[fd].peer = 0;
  return 0;
}
/** 上一个程序没收拾就断了的话，管道会留在那里，占着位置。连一下试试，没人应就去掉。 */
static void clearStale(const struct sockaddr_un *pipe, int type) {
  int probe = socket(AF_UNIX, type, 0);
  if (probe >= 0 && connect(probe, (const void *)pipe, pipe->sun_len) && errno == ECONNREFUSED) unlink(pipe->sun_path);
  if (probe >= 0) close(probe);
}

static int my_socket(int family, int type, int protocol) {
  int fd = socket(family, type, protocol);
  if (fd >= 0 && fd < MAX) swapped[fd].on = 0; // 这个编号以前可能是别的
  return fd;
}
HOOK(socket)

static int my_close(int fd) {
  if (fd >= 0 && fd < MAX) swapped[fd].on = 0;
  return close(fd);
}
HOOK(close)

// ---------- 监听 ----------

static int my_bind(int fd, const struct sockaddr *to, socklen_t size) {
  int wanted = portOf(to), type;
  if (!folder() || fd < 0 || fd >= MAX || wanted < 0 || (type = typeOf(fd)) < 0 || swap(fd, to->sa_family, type)) return bind(fd, to, size);
  for (int i = 0; i < 50; i++) {
    int port = wanted ? wanted : 20000 + (int)arc4random_uniform(20000);
    struct sockaddr_un pipe = pipeOf(port, type);
    if (wanted) clearStale(&pipe, type);
    if (!bind(fd, (void *)&pipe, pipe.sun_len)) {
      swapped[fd].mine = port;
      // Node 那边看这个文件，知道是谁在用。
      char path[sizeof pipe.sun_path + 4];
      snprintf(path, sizeof path, "%s.pid", pipe.sun_path);
      FILE *note = type == SOCK_STREAM ? fopen(path, "w") : NULL;
      if (note) {
        fprintf(note, "%d", getpid());
        fclose(note);
      }
      return 0;
    }
    if (wanted || errno != EADDRINUSE) return -1;
  }
  return -1;
}
HOOK(bind)

static int my_accept(int fd, struct sockaddr *from, socklen_t *size) {
  if (!ON(fd)) return accept(fd, from, size);
  int visitor = accept(fd, NULL, NULL);
  if (visitor < 0 || visitor >= MAX) return visitor;
  swapped[visitor] = swapped[fd];
  swapped[visitor].peer = 40000 + visitor % 20000;
  tell(swapped[fd].family, swapped[visitor].peer, from, size);
  return visitor;
}
HOOK(accept)

// ---------- 连接同一份副本里的其他程序 ----------

static int my_connect(int fd, const struct sockaddr *to, socklen_t size) {
  int port = portOf(to), type;
  const char *gate = getenv("JIANSHI_GATE"); // 上网要连渐识渐行的转接（见 gate.ts），那个端口是真的，不换
  if (!folder() || fd < 0 || fd >= MAX || port <= 0 || !isLocal(to) || (gate && atoi(gate) == port) || (type = typeOf(fd)) < 0) return connect(fd, to, size);
  struct sockaddr_un pipe = pipeOf(port, type);
  if (access(pipe.sun_path, F_OK)) {
    errno = ECONNREFUSED; // 那边没有程序在听，照平时的样子报错
    return -1;
  }
  if (!swapped[fd].on && swap(fd, to->sa_family, type)) return -1;
  swapped[fd].peer = port;
  return connect(fd, (void *)&pipe, pipe.sun_len);
}
HOOK(connect)

static ssize_t my_sendto(int fd, const void *data, size_t length, int flags, const struct sockaddr *to, socklen_t size) {
  if (!ON(fd) || portOf(to) <= 0 || !isLocal(to)) return sendto(fd, data, length, flags, to, size);
  struct sockaddr_un pipe = pipeOf(portOf(to), SOCK_DGRAM);
  return sendto(fd, data, length, flags, (void *)&pipe, pipe.sun_len);
}
HOOK(sendto)

static ssize_t my_recvfrom(int fd, void *data, size_t length, int flags, struct sockaddr *from, socklen_t *size) {
  if (!ON(fd) || !from) return recvfrom(fd, data, length, flags, from, size);
  struct sockaddr_un pipe = {0};
  socklen_t room = sizeof pipe;
  ssize_t got = recvfrom(fd, data, length, flags, (void *)&pipe, &room);
  const char *name = got < 0 ? NULL : strrchr(pipe.sun_path, '/'); // 名字是 u 加端口
  if (got >= 0) tell(swapped[fd].family, name ? atoi(name + 2) : 1, from, size);
  return got;
}
HOOK(recvfrom)

// ---------- 问起来，都照原来的样子回答 ----------

static int my_getsockname(int fd, struct sockaddr *to, socklen_t *size) {
  if (!ON(fd)) return getsockname(fd, to, size);
  tell(swapped[fd].family, swapped[fd].mine ? swapped[fd].mine : 40000 + fd % 20000, to, size);
  return 0;
}
HOOK(getsockname)

static int my_getpeername(int fd, struct sockaddr *to, socklen_t *size) {
  if (!ON(fd)) return getpeername(fd, to, size);
  if (!swapped[fd].peer) {
    errno = ENOTCONN;
    return -1;
  }
  tell(swapped[fd].family, swapped[fd].peer, to, size);
  return 0;
}
HOOK(getpeername)

/** 只有真的网络才有的设置，管道不认，当作设好了。 */
static int my_setsockopt(int fd, int level, int name, const void *value, socklen_t size) {
  return ON(fd) && level != SOL_SOCKET ? 0 : setsockopt(fd, level, name, value, size);
}
HOOK(setsockopt)

static int my_getsockopt(int fd, int level, int name, void *value, socklen_t *size) {
  if (!ON(fd) || level == SOL_SOCKET) return getsockopt(fd, level, name, value, size);
  if (value && size) memset(value, 0, *size);
  return 0;
}
HOOK(getsockopt)

/** 有哪些网卡：沙盒不让看，Gradle 又非要看。只说有本机这一个，不透露用户的地址。 */
static const short FLAGS = (short)(IFF_UP | IFF_LOOPBACK | IFF_RUNNING | IFF_MULTICAST);
static struct sockaddr_in four = { .sin_len = sizeof four, .sin_family = AF_INET }, fourMask = { .sin_len = sizeof four, .sin_family = AF_INET };
static struct sockaddr_in6 six = { .sin6_len = sizeof six, .sin6_family = AF_INET6, .sin6_addr = IN6ADDR_LOOPBACK_INIT }, sixMask = { .sin6_len = sizeof six, .sin6_family = AF_INET6 };
static struct ifaddrs cards[2];

static int my_getifaddrs(struct ifaddrs **list) {
  if (!folder()) return getifaddrs(list);
  four.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  fourMask.sin_addr.s_addr = htonl(0xff000000);
  memset(&sixMask.sin6_addr, 0xff, sizeof sixMask.sin6_addr);
  cards[0] = (struct ifaddrs){ .ifa_next = &cards[1], .ifa_name = "lo0", .ifa_flags = (unsigned short)FLAGS, .ifa_addr = (void *)&four, .ifa_netmask = (void *)&fourMask };
  cards[1] = (struct ifaddrs){ .ifa_name = "lo0", .ifa_flags = (unsigned short)FLAGS, .ifa_addr = (void *)&six, .ifa_netmask = (void *)&sixMask };
  *list = cards;
  return 0;
}
HOOK(getifaddrs)

static void my_freeifaddrs(struct ifaddrs *list) {
  if (list != cards) freeifaddrs(list);
}
HOOK(freeifaddrs)

static unsigned my_if_nametoindex(const char *name) { return folder() ? !strcmp(name, "lo0") : if_nametoindex(name); }
HOOK(if_nametoindex)

static int my_ioctl(int fd, unsigned long what, ...) {
  va_list rest;
  va_start(rest, what);
  void *value = va_arg(rest, void *);
  va_end(rest);
  if (folder() && value && what == SIOCGIFFLAGS) ((struct ifreq *)value)->ifr_flags = FLAGS;
  else if (folder() && value && what == SIOCGIFMTU) ((struct ifreq *)value)->ifr_mtu = 16384;
  else return ioctl(fd, what, value);
  return 0;
}
HOOK(ioctl)
