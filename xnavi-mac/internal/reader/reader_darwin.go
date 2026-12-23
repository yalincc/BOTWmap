//go:build darwin && arm64

package reader

import (
	"context"
	_ "embed"
	"errors"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
)

//go:embed reader.py
var script string

func GamePID() (string, error) {
	out, err := exec.Command("/usr/bin/pgrep", "-U", strconv.Itoa(os.Getuid()), "-x", "totk-native").Output()
	if err != nil {
		return "", errors.New("请先启动 MacNativeGames《旷野之息》1.9.0 并进入游戏")
	}
	pids := strings.Fields(string(out))
	if len(pids) != 1 {
		return "", errors.New("请只保留一个 MacNativeGames 游戏进程")
	}
	return pids[0], nil
}

// The helper takes only its embedded source and the selected PID. The
// parent process stays unprivileged and receives fixed-size position frames.
func Start(ctx context.Context, pid string) (*exec.Cmd, io.ReadCloser, error) {
	cmd := exec.CommandContext(ctx, "/usr/bin/sudo", "-k", "--", "/usr/bin/python3", "-I", "-B", "-S", "-", pid)
	cmd.Stdin = strings.NewReader(script)
	cmd.Stderr = os.Stderr
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return nil, nil, err
	}
	if err := cmd.Start(); err != nil {
		pipe.Close()
		return nil, nil, err
	}
	return cmd, pipe, nil
}
