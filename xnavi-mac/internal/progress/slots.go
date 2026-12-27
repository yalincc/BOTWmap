package progress

import (
	"encoding/binary"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// MacNativeGames BOTW 1.9.0. Reject other layouts and partial files.
const (
	gameSize     = 1027248
	captionSize  = 1528
	optionSize   = 920
	saveTime     = 0x0ba7cf40
	hardMode     = 0xe51256e2
	lastHardMode = 0x63ac9976
)

var errInvalid = errors.New("存档尚未写完或格式不匹配")
var errWaiting = errors.New("等待当前模式的存档")

func DefaultRoot() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, "Library", "Application Support", "MacNativeGames", "BotW", "profile", "save"), nil
}

func profile(root string) (string, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", errWaiting
	}
	if resolved != abs {
		return "", errInvalid
	}
	list, err := os.ReadDir(abs)
	if err != nil {
		return "", errWaiting
	}
	var dir string
	for _, d := range list {
		name := d.Name()
		if !d.IsDir() || len(name) != 32 || strings.Trim(name, "0123456789abcdefABCDEF") != "" {
			continue
		}
		if dir != "" {
			return "", errors.New("发现多个游戏用户，暂停自动同步")
		}
		dir = filepath.Join(abs, name)
	}
	if dir == "" {
		return "", errWaiting
	}
	return dir, nil
}

type stamp struct {
	path string
	mod  time.Time
}

func inspect(path string, size int64) (stamp, error) {
	fi, err := os.Lstat(path)
	if err != nil {
		return stamp{}, err
	}
	if !fi.Mode().IsRegular() || fi.Size() != size {
		return stamp{}, errInvalid
	}
	return stamp{path, fi.ModTime()}, nil
}

// Only open existing regular files for reading. No locks, copies or write handles.
func decode(s stamp, size int64) (map[uint32]uint32, error) {
	resolved, err := filepath.EvalSymlinks(s.path)
	if err != nil || resolved != s.path {
		return nil, errInvalid
	}
	f, err := os.Open(s.path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() || fi.Size() != size || fi.ModTime() != s.mod {
		return nil, errInvalid
	}
	buf, err := io.ReadAll(io.LimitReader(f, size+1))
	if err != nil || int64(len(buf)) != size {
		return nil, errInvalid
	}
	end, err := os.Lstat(s.path)
	if err != nil || !os.SameFile(fi, end) || end.ModTime() != s.mod || end.Size() != size {
		return nil, errInvalid
	}
	u := binary.LittleEndian.Uint32
	if u(buf) != 0x4730 || u(buf[4:]) != 0xffffffff || u(buf[8:]) != 1 {
		return nil, errInvalid
	}
	flags := make(map[uint32]uint32, len(buf)/24)
	for off := 12; off+8 <= len(buf); off += 8 {
		flags[u(buf[off:])] = u(buf[off+4:])
	}
	return flags, nil
}

type slot struct {
	data, caption stamp
	saved         uint32
	master        bool
}

func newest(dir string) (slot, error) {
	opt, err := inspect(filepath.Join(dir, "option.sav"), optionSize)
	if err != nil {
		return slot{}, errWaiting
	}
	options, err := decode(opt, optionSize)
	if err != nil {
		return slot{}, err
	}
	mode, ok := options[lastHardMode]
	if !ok || mode > 1 {
		return slot{}, errInvalid
	}
	var best slot
	for i := 0; i < 8; i++ {
		path := filepath.Join(dir, strconv.Itoa(i))
		fi, err := os.Lstat(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || !fi.IsDir() {
			return slot{}, errInvalid
		}
		cap, err := inspect(filepath.Join(path, "caption.sav"), captionSize)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return slot{}, err
		}
		meta, err := decode(cap, captionSize)
		if err != nil {
			return slot{}, err
		}
		hard, ok := meta[hardMode]
		if !ok || hard > 1 {
			return slot{}, errInvalid
		}
		saved := meta[saveTime]
		if hard != mode || saved == 0 || saved < best.saved {
			continue
		}
		data, err := inspect(filepath.Join(path, "game_data.sav"), gameSize)
		if err != nil {
			return slot{}, err
		}
		// SaveTime is the game's own clock. File time only breaks same-second ties.
		if saved > best.saved || data.mod.After(best.data.mod) {
			best = slot{data, cap, saved, hard != 0}
		}
	}
	if best.saved == 0 {
		return slot{}, errWaiting
	}
	return best, nil
}
