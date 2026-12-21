class Evkh < Formula
  desc "Local-first, reversible context folding (эвхэх) for AI coding agents"
  homepage "https://github.com/themuuln/evkh"
  license "MIT"
  head "https://github.com/themuuln/evkh.git", branch: "main"

  depends_on "node"

  def install
    system "node", "scripts/build.mjs", "--engine=node"
    libexec.install "dist", "package.json", "scripts/rerank_worker.py"
    bin.write_exec_script libexec/"dist/cli.js"
    mv bin/"cli.js", bin/"evkh"
  end

  test do
    assert_match(/\d+\.\d+\.\d+/, shell_output("#{bin}/evkh --version"))
    assert_match "security_default_loopback", shell_output("#{bin}/evkh doctor")
  end
end
