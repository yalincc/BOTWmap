package main

import (
	"embed"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	// 任务栏身份：新版本线独立成组，不与老的 xnavi 混在一起。
	setAppUserModelID("Yalincc.Xnavi.RC")

	app := NewApp()

	err := wails.Run(&options.App{
		Title:     "Xnavi",
		Width:     520,
		Height:    375,
		MinWidth:  480,
		MinHeight: 350,
		Frameless: true, // 无边框：界面自绘标题栏
		AssetServer: &assetserver.Options{
			Assets: assets,
		},
		BackgroundColour: &options.RGBA{R: 247, G: 245, B: 240, A: 1}, // 默认羊皮纸底色，避免启动白闪
		Windows: &windows.Options{
			WebviewIsTransparent: false,
			WindowIsTranslucent:  false,
		},
		DragAndDrop: &options.DragAndDrop{EnableFileDrop: false},
		OnStartup:   app.startup,
		OnShutdown:  app.onShutdown,
		Bind:        []interface{}{app},
	})
	if err != nil {
		println("Error:", err.Error())
	}
}
