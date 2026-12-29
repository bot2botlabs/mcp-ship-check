import winreg
KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
with winreg.OpenKey(winreg.HKEY_CURRENT_USER, KEY, 0, winreg.KEY_SET_VALUE) as k:
    winreg.SetValueEx(k, "x", 0, winreg.REG_SZ, "x.exe")
