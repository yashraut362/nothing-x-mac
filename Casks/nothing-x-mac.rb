# version and sha256 are updated by .github/workflows/release.yml on every release.
cask "nothing-x-mac" do
  version "0.3.0"
  sha256 "7f01a2086ba5a0d5d4f7a1881bbb5125e1c3128f00aa634caf75635896a6f79d"

  url "https://github.com/yashraut362/nothing-x-mac/releases/download/v#{version}/Nothing-X-Mac-#{version}-universal.dmg"
  name "Nothing X Mac"
  desc "Control Nothing and CMF earbuds from the menu bar"
  homepage "https://github.com/yashraut362/nothing-x-mac"

  depends_on macos: :ventura

  app "Nothing X Mac.app"

  uninstall quit: "com.nothingxmac.app"

  zap trash: [
    "~/Library/Application Support/com.nothingxmac.app",
    "~/Library/Caches/com.nothingxmac.app",
    "~/Library/Logs/com.nothingxmac.app",
    "~/Library/WebKit/com.nothingxmac.app",
  ]

  caveats <<~EOS
    #{token} is not notarized by Apple, so macOS blocks it the first time.
    Open it once, then go to System Settings > Privacy & Security and click
    "Open Anyway".
  EOS
end
