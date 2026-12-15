; 安装模式：不问「为当前用户还是所有用户安装」，固定装给当前用户。
; 好处：不需要管理员权限、不弹授权窗口；升级和卸载也一样。普通用户不需要理解这两种的区别。
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend
