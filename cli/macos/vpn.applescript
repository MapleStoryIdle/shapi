on run argv
    set targetTitle to item 1 of argv
    tell application "System Events" to tell process "SystemUIServer"
        set vpnItem to first menu bar item of menu bar 1 whose description is "VPN"
        if exists menu 1 of vpnItem then
            if (item 1 of (get size of menu 1 of vpnItem)) > 0 then return "busy"
        end if
        click vpnItem
        try
            delay 0.2
            set vpnMenu to menu 1 of vpnItem
            if (item 1 of (get size of vpnMenu)) = 0 then error "VPN menu unavailable"
            set labels to name of menu items of vpnMenu
            set flags to enabled of menu items of vpnMenu
            set output to ""
            set matched to 0
            repeat with i from 1 to count of labels
                set labelText to item i of labels
                if labelText is not missing value and labelText does not contain "tailscale" then
                    if labelText does not contain linefeed and labelText does not contain return and labelText does not contain tab then
                        set output to output & (item i of flags as text) & tab & labelText & linefeed
                        considering case and diacriticals
                            if targetTitle is not "" and labelText is targetTitle and item i of flags then
                                if matched is not 0 then error "Ambiguous VPN"
                                set matched to i
                            end if
                        end considering
                    end if
                end if
            end repeat
            if matched is not 0 then
                set allowed to false
                repeat with j from 1 to count of labels
                    set profile to item j of labels
                    if profile is not missing value and not (item j of flags) then
                        considering case and diacriticals
                            if targetTitle is in {"连接" & profile, "连接 " & profile, "Connect " & profile, "断开与" & profile & "的连接", "断开与 " & profile & " 的连接", "断开" & profile, "Disconnect " & profile, "Disconnect from " & profile} then set allowed to true
                        end considering
                    end if
                end repeat
                if not allowed then error "Invalid profile"
                set btn to menu item matched of vpnMenu
                considering case and diacriticals
                    if name of btn is not targetTitle or not enabled of btn then error "VPN menu changed"
                end considering
                perform action "AXPress" of btn
                return "pressed"
            end if
            perform action "AXCancel" of vpnMenu
            return output
        on error
            try
                perform action "AXCancel" of menu 1 of vpnItem
            end try
            error "VPN menu unavailable"
        end try
    end tell
end run
