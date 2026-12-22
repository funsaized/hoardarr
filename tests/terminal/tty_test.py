"""Shell handoff includes the real prompt, foreground ownership and exact tty modes."""
import os
import unittest

from take import Take


class TtyHandoff(unittest.TestCase):
    def test_teardown_with_another_master_does_not_type_into_a_running_program(self):
        p = Take()
        other = os.dup(p.fd)
        try:
            p.key("bash -c 'echo REA\"DY\"; read -r ignored'\r", .05)
            p.wait("READY")
            self.assertNotEqual(os.tcgetpgrp(p.fd), p.foreground)
            p.key = lambda *_: self.fail("sent input while closing the test")
            p.close()
            with self.assertRaises(ChildProcessError):
                os.waitpid(p.pid, os.WNOHANG)
        finally:
            os.close(other)

    def test_old_prompt_exposed_before_tty_restore(self):
        p = Take()
        try:
            # Expose the original command line longer than the normal drain
            # interval. The child, with the tty still raw, owns the foreground.
            p.key(r"""bash -c 'saved=$(stty -g); stty raw -echo; printf "\033[?1049hRunning"; sleep .2; printf "\033[?1049l"; sleep .45; stty "$saved"'"""+"\r", .01)
            p.wait("Running")
            self.assertNotEqual(os.tcgetpgrp(p.fd), p.foreground)
            p.shell()
            self.assertEqual(os.tcgetpgrp(p.fd), p.pid)
        finally:
            p.close()


if __name__ == "__main__":
    unittest.main()
