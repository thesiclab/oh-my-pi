require 'json'
require 'open3'
require 'yaml'

root = File.expand_path('../../..', __dir__)
workflow = YAML.safe_load_file(File.join(root, '.github/workflows/trailcam-release.yml'))
job = workflow.fetch('jobs').fetch('publish')
steps = job.fetch('steps')
count = 0
check = lambda do |name, condition|
  abort "FAIL: #{name}" unless condition
  count += 1
  puts "ok #{count} - #{name}"
end

check.call('only published GitHub releases trigger publication', workflow.fetch('on') == {
  'release' => { 'types' => ['published'] }
})
check.call('only the publish job can request an OIDC token',
  workflow.fetch('permissions') == { 'contents' => 'read' } &&
    workflow.fetch('jobs').keys == ['publish'] &&
    job.fetch('environment') == 'npm' &&
    job.fetch('permissions') == { 'contents' => 'read', 'id-token' => 'write' })
check.call('checkout and setup-node are pinned to full SHAs', steps.filter_map { |step| step['uses'] } == [
  'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09',
  'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce'
])
check.call('public npm publishing uses no static credential',
  steps[0].fetch('with').fetch('persist-credentials') == false &&
    steps[1].fetch('with').fetch('registry-url') == 'https://registry.npmjs.org' &&
    !workflow.to_s.match?(/\b(?:secrets\.|NPM_TOKEN\b|NODE_AUTH_TOKEN\b)/))

tag_step = steps.find { |step| step['name'] == 'Check release tag' }
pack_step = steps.find { |step| step['run'] == 'bash scripts/trailcam/build-check.sh bun scripts/trailcam/pack.ts' }
check.call('verify the release tag, then run the verified build and the shared packer, then publish',
  tag_step && pack_step && steps.index(tag_step) < steps.index(pack_step) && pack_step != steps.last)
check.call('only the verified build step receives the GitHub token',
  pack_step.dig('env', 'GITHUB_TOKEN') == '${{ github.token }}' &&
    [workflow, job, *(steps - [pack_step])].none? { |entry| entry.fetch('env', {}).key?('GITHUB_TOKEN') })
version = JSON.parse(File.read(File.join(root, 'trailcam.version.json'))).fetch('version')
check.call('tag validation receives the GitHub prerelease flag',
  tag_step.dig('env', 'PRERELEASE') == '${{ toJSON(github.event.release.prerelease) }}')
tag_guard = lambda do |tag, prerelease|
  Open3.capture3({ 'GITHUB_REF_NAME' => tag, 'PRERELEASE' => prerelease, 'GITHUB_ENV' => '/dev/stdout' },
                 'bash', '-euc', tag_step.fetch('run'), chdir: root)
end
nightly = "#{version}-nightly.20280229"
other = "#{version.split('.').first.to_i + 1}.0.0"
[[version, 'false', 'latest'], [nightly, 'true', 'nightly']].each do |packed, prerelease, channel|
  output, error, status = tag_guard.call("v#{packed}", prerelease)
  abort error unless status.success?
  env = output.lines.to_h { |line| line.chomp.split('=', 2) }
  tarball = "./dist/trailcam-#{packed}.tgz"
  check.call("#{channel} packs the tagged version", env.fetch('TRAILCAM_PACK_VERSION') == packed)
  # Capture the real publish step's argv without contacting npm.
  args, published = Open3.capture2e(env, 'bash', '-euc', "npm() { printf '%s\\n' \"$@\"; }\n#{steps.last.fetch('run')}")
  check.call("#{channel} publishes only the matching tarball with provenance", published.success? &&
    args.lines.map(&:chomp) == ['publish', '--provenance', '--access', 'public', '--tag', channel, tarball])
end
[
  ["v#{nightly}", 'false'], ["v#{version}", 'true'], ["v#{version}", ''], [nightly, 'true'],
  ["v#{other}", 'false'], ["v#{other}-nightly.20280229", 'true'],
  ["v#{version}-rc.1", 'true'], ["v#{version}-nightly.20270229", 'true'],
  ["v#{version}-nightly.2028123", 'true'], ["v#{nightly}.1", 'true'], ["v#{nightly}+build", 'true']
].each do |tag, prerelease|
  output, _, status = tag_guard.call(tag, prerelease)
  check.call("reject #{tag} with prerelease=#{prerelease.inspect} before exporting anything",
    !status.success? && output.empty?)
end
puts "#{count} offline release checks passed"
