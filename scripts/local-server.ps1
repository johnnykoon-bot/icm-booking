param(
    [int]$Port = 8080,
    [switch]$OpenBrowser,
    [int]$MaxRequests = 0
)

$ErrorActionPreference = "Stop"

$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not $RootDir.EndsWith([System.IO.Path]::DirectorySeparatorChar)) {
    $RootPrefix = $RootDir + [System.IO.Path]::DirectorySeparatorChar
} else {
    $RootPrefix = $RootDir
}

function Get-ContentType {
    param([string]$FilePath)
    $ext = [System.IO.Path]::GetExtension($FilePath).ToLowerInvariant()
    switch ($ext) {
        ".html" { return "text/html; charset=utf-8" }
        ".htm"  { return "text/html; charset=utf-8" }
        ".css"  { return "text/css; charset=utf-8" }
        ".js"   { return "application/javascript; charset=utf-8" }
        ".mjs"  { return "application/javascript; charset=utf-8" }
        ".json" { return "application/json; charset=utf-8" }
        ".svg"  { return "image/svg+xml" }
        ".png"  { return "image/png" }
        ".jpg"  { return "image/jpeg" }
        ".jpeg" { return "image/jpeg" }
        ".gif"  { return "image/gif" }
        ".ico"  { return "image/x-icon" }
        ".sql"  { return "text/plain; charset=utf-8" }
        ".md"   { return "text/plain; charset=utf-8" }
        ".txt"  { return "text/plain; charset=utf-8" }
        default { return "application/octet-stream" }
    }
}

$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
$listener.Start()
$served = 0

try {
    $url = "http://127.0.0.1:$Port/"
    Write-Host "Serving $RootDir at $url"
    if ($MaxRequests -eq 0) {
        Write-Host "Keep this window open while testing. Press Ctrl+C to stop."
    }
    if ($OpenBrowser) {
        Start-Process $url | Out-Null
    }

    while ($true) {
        $client = $listener.AcceptTcpClient()
        try {
            $stream = $client.GetStream()
            $stream.ReadTimeout = 5000
            $stream.WriteTimeout = 5000
            $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::ASCII, $false, 1024, $true)

            $requestLine = $reader.ReadLine()
            if ([string]::IsNullOrEmpty($requestLine)) {
                $reader.Dispose()
                continue
            }

            # Drain remaining HTTP request headers
            while ($true) {
                $hdr = $reader.ReadLine()
                if ($null -eq $hdr -or $hdr -eq "") { break }
            }
            $reader.Dispose()

            $parts = $requestLine.Split(" ")
            $method = if ($parts.Length -ge 1) { $parts[0].ToUpperInvariant() } else { "GET" }
            $rawTarget = if ($parts.Length -ge 2) { $parts[1] } else { "/" }

            $qIdx = $rawTarget.IndexOf("?")
            $rawPath = if ($qIdx -ge 0) { $rawTarget.Substring(0, $qIdx) } else { $rawTarget }
            $decodedPath = [System.Uri]::UnescapeDataString($rawPath)
            if ($decodedPath -eq "/" -or $decodedPath -eq "") {
                $decodedPath = "/index.html"
            }

            $relPath = $decodedPath.TrimStart("/").Replace("/", [System.IO.Path]::DirectorySeparatorChar)
            $fullPath = [System.IO.Path]::GetFullPath((Join-Path $RootDir $relPath))

            $allowed = $fullPath.StartsWith($RootPrefix, [System.StringComparison]::OrdinalIgnoreCase) -or
                       $fullPath.Equals($RootDir, [System.StringComparison]::OrdinalIgnoreCase)

            if (-not $allowed -or -not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
                $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found")
                $header = "HTTP/1.1 404 Not Found`r`nContent-Type: text/plain; charset=utf-8`r`nContent-Length: $($bodyBytes.Length)`r`nCache-Control: no-cache`r`nConnection: close`r`n`r`n"
                $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
                $stream.Write($headerBytes, 0, $headerBytes.Length)
                if ($method -ne "HEAD") {
                    $stream.Write($bodyBytes, 0, $bodyBytes.Length)
                }
            } else {
                $bodyBytes = [System.IO.File]::ReadAllBytes($fullPath)
                $mime = Get-ContentType -FilePath $fullPath
                $header = "HTTP/1.1 200 OK`r`nContent-Type: $mime`r`nContent-Length: $($bodyBytes.Length)`r`nCache-Control: no-cache`r`nConnection: close`r`n`r`n"
                $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
                $stream.Write($headerBytes, 0, $headerBytes.Length)
                if ($method -ne "HEAD") {
                    $stream.Write($bodyBytes, 0, $bodyBytes.Length)
                }
            }
            $stream.Flush()
        } catch {
            # Ignore per-connection client aborts and continue serving
        } finally {
            $client.Close()
        }

        $served++
        if ($MaxRequests -gt 0 -and $served -ge $MaxRequests) {
            break
        }
    }
} finally {
    $listener.Stop()
}
