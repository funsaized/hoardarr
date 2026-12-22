// A single test transport on an inherited socketpair. No listener, login,
// shell, supplied command execution, or access to system host keys.
#include <assert.h>
#include <errno.h>
#include <libssh/libssh.h>
#include <libssh/callbacks.h>
#include <libssh/server.h>
#include <poll.h>
#include <pty.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#ifdef NDEBUG
#error This fixture requires assertions
#endif

static int resize_peer(ssh_session session, ssh_channel channel, int width,
                       int height, int px, int py, void *data) {
  (void)session;
  (void)channel;
  (void)px;
  (void)py;
  if (width < 1 || width > 512 || height < 1 || height > 256)
    return -1;
  struct winsize size = {.ws_row = height, .ws_col = width};
  if (ioctl(*(int *)data, TIOCSWINSZ, &size) != 0)
    return -1;
  fprintf(stderr, "resize %dx%d\n", width, height);
  return 0;
}

static ssh_channel open_demo(ssh_session s) {
  int ready = 0, pty = 0;
  ssh_channel ch = NULL;
  for (;;) {
    ssh_message m = ssh_message_get(s);
    assert(m);
    int t = ssh_message_type(m), sub = ssh_message_subtype(m);
    if (t == SSH_REQUEST_SERVICE) {
      assert(ssh_message_service_reply_success(m) == SSH_OK);
    } else if (t == SSH_REQUEST_AUTH && sub == SSH_AUTH_METHOD_NONE &&
               !strcmp(ssh_message_auth_user(m), "fixture")) {
      assert(ssh_message_auth_reply_success(m, 0) == SSH_OK);
      ready = 1;
    } else if (ready && t == SSH_REQUEST_CHANNEL_OPEN &&
               sub == SSH_CHANNEL_SESSION && !ch) {
      ch = ssh_message_channel_request_open_reply_accept(m);
      assert(ch);
    } else if (ch && t == SSH_REQUEST_CHANNEL &&
               sub == SSH_CHANNEL_REQUEST_PTY) {
      assert(ssh_message_channel_request_reply_success(m) == SSH_OK);
      pty = 1;
    } else if (pty && t == SSH_REQUEST_CHANNEL &&
               sub == SSH_CHANNEL_REQUEST_EXEC &&
               !strcmp(ssh_message_channel_request_command(m), "demo")) {
      assert(ssh_message_channel_request_reply_success(m) == SSH_OK);
      ssh_message_free(m);
      return ch;
    } else {
      ssh_message_reply_default(m);
    }
    ssh_message_free(m);
  }
}

// Optional monotonic boundary trace for the synthetic contention control.
// Positive lengths are bytes delivered to the PTY. Never record input or output.
static void observation(FILE *trace, int length) {
  if (!trace)
    return;
  struct timespec now;
  assert(!clock_gettime(CLOCK_MONOTONIC, &now));
  assert(fprintf(trace, "%ld.%09ld %d\n", (long)now.tv_sec, now.tv_nsec,
                 length) > 0);
}

int main(int argc, char **argv) {
  assert(argc == 3 && getuid() != 0);
  int fd = atoi(argv[1]), master, config = 0;
  struct sockaddr_storage addr;
  socklen_t n = sizeof(addr);
  assert(getpeername(fd, (struct sockaddr *)&addr, &n) == 0 &&
         addr.ss_family == AF_UNIX);
  assert(ssh_init() == SSH_OK);
  ssh_bind b = ssh_bind_new();
  ssh_session s = ssh_new();
  ssh_key key;
  char *pub;
#if LIBSSH_VERSION_INT >= SSH_VERSION_INT(0, 12, 0)
  assert(ssh_pki_generate_key(SSH_KEYTYPE_ED25519, NULL, &key) == SSH_OK);
#else
  /* The Debian Bookworm runtime supplies libssh 0.10. */
  assert(ssh_pki_generate(SSH_KEYTYPE_ED25519, 0, &key) == SSH_OK);
#endif
  assert(ssh_pki_export_pubkey_base64(key, &pub) == SSH_OK);
  FILE *pin = fopen("known_hosts", "wx");
  assert(pin);
  fprintf(pin, "fixture.invalid ssh-ed25519 %s\n", pub);
  assert(fclose(pin) == 0);
  ssh_string_free_char(pub);
  assert(ssh_bind_options_set(b, SSH_BIND_OPTIONS_PROCESS_CONFIG, &config) ==
         SSH_OK);
  assert(ssh_bind_options_set(b, SSH_BIND_OPTIONS_IMPORT_KEY, key) == SSH_OK);
  assert(ssh_bind_accept_fd(b, s, fd) == SSH_OK);
  assert(ssh_handle_key_exchange(s) == SSH_OK);
  ssh_channel ch = open_demo(s);
  struct timespec started;
  FILE *timer = fopen("started", "wx");
  assert(timer && clock_gettime(CLOCK_MONOTONIC, &started) == 0);
  fprintf(timer, "%ld.%09ld", (long)started.tv_sec, started.tv_nsec);
  assert(fclose(timer) == 0);
  struct winsize size = {.ws_row = 24, .ws_col = 80};
  pid_t pid = forkpty(&master, NULL, NULL, &size);
  assert(pid >= 0);
  if (!pid) {
    close(fd);
    char *path = getenv("DEMO_TERMINAL");
    char *sock = getenv("DEMO_SOCKET");
    if (!strcmp(argv[2], "tour") || !strcmp(argv[2], "still")) {
      execl(path, path, "--runtime", sock, "--ssh", "--session", "tour",
            "--motion", !strcmp(argv[2], "still") ? "Still" : "Always", NULL);
      _exit(127);
    }
    if (!strcmp(argv[2], "owner")) {
      execl(path, path, "--runtime", sock, "--ssh", "--session", "race", "--motion", "Skip", NULL);
      _exit(127);
    }
    if (!strcmp(argv[2], "episode")) {
      execl(path, path, "--socket", sock, "--ssh", "--commands", "--session", "owner", NULL);
      _exit(127);
    }
    if (!strcmp(argv[2], "draft") || !strcmp(argv[2], "draft-mux")) {
      // A separate read-only fixture checks the entire parked value at exit.
      if (!strcmp(argv[2], "draft-mux"))
        execlp("tmux", "tmux", "-f", "/dev/null", "-S", "mux", "new-session",
               path, "--socket", sock, "--ssh", "--session", "retained", "--motion", "Skip", NULL);
      else
        execl(path, path, "--socket", sock, "--ssh", "--session", "retained",
              "--motion", "Skip", NULL);
      _exit(127);
    }
    if (!strcmp(argv[2], "tmux"))
      execlp("tmux", "tmux", "-f", "/dev/null", "-S", "mux", "new-session",
             path, "--socket", sock, "--ssh", NULL);
    else
      execl(path, path, "--socket", sock, "--ssh", NULL);
    _exit(127);
  }
  struct ssh_channel_callbacks_struct callbacks = {
      .userdata = &master, .channel_pty_window_change_function = resize_peer};
  struct ssh_server_callbacks_struct server = {0};
  ssh_callbacks_init(&server);
  ssh_callbacks_init(&callbacks);
  if (!strcmp(argv[2], "tour") || !strcmp(argv[2], "still")) {
    assert(ssh_set_server_callbacks(s, &server) == SSH_OK);
    assert(ssh_set_channel_callbacks(ch, &callbacks) == SSH_OK);
  }
  FILE *trace = NULL;
  if (getenv("DEMO_MEASURE_PEER")) {
    trace = fopen("timing/peer.times", "wx");
    assert(trace);
    assert(setvbuf(trace, NULL, _IOLBF, 0) == 0);
  }
  struct pollfd fds[] = {{fd, POLLIN, 0}, {master, POLLIN, 0}};
  char buf[16384];
  // Only the synthetic edit probe enables this check. It sends 'a' to open
  // Ask, then the fixed Edits.key sequence, followed by Ctrl-D. Compare at
  // the PTY write boundary even across a clear. Never save keystrokes.
  int edits = -1;
  int done = 0;
  for (;;) {
    if (poll(fds, 2, 1000) < 0 && errno != EINTR)
      break;
    int k;
    while ((k = ssh_channel_read_nonblocking(ch, buf, sizeof(buf), 0)) > 0) {
      assert(write(master, buf, k) == k);
      observation(trace, k);
      if (trace) {
        for (int i = 0; i < k; ++i) {
          assert(!done);
          if (edits == -1) {
            assert(buf[i] == 'a');
          } else if (buf[i] == 4) {
            done = 1;
            continue;
          } else {
            int expected = edits && edits % 40 == 0 ? 21 : 'a' + edits % 26;
            assert(buf[i] == expected);
          }
          ++edits;
        }
      }
    }
    if (k == SSH_ERROR || ssh_channel_is_eof(ch) || !ssh_is_connected(s))
      break;
    if (fds[1].revents) {
      int len = read(master, buf, sizeof(buf));
      if (len <= 0)
        break;
      observation(trace, -len);
      for (int i = 0; i < len; i += k) {
        k = ssh_channel_write(ch, buf + i, len - i);
        assert(k > 0);
      }
    }
  }
  if (trace) {
    assert(fclose(trace) == 0);
    FILE *count = fopen("peer.matched", "wx");
    assert(count && done && edits >= 0);
    fprintf(count, "%d\n", edits);
    assert(fclose(count) == 0);
  }
  close(master);
  int status;
  assert(waitpid(pid, &status, 0) == pid);
  ssh_channel_request_send_exit_status(
      ch, WIFEXITED(status) ? WEXITSTATUS(status) : 1);
  ssh_channel_send_eof(ch);
  ssh_channel_close(ch);
  ssh_channel_free(ch);
  ssh_disconnect(s);
  ssh_free(s);
  ssh_bind_free(b);
  ssh_finalize();
  return status == 0 ? 0 : 1;
}
