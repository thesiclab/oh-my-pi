require 'fileutils'
require 'json'
require 'open3'
require 'tmpdir'
require 'yaml'

root = File.expand_path('../../..', __dir__)
workflow = YAML.safe_load_file(File.join(root, '.github/workflows/trailcam-release.yml'))
jobs = workflow.fetch('jobs')
build = jobs.fetch('build')
publish = jobs.fetch('publish')
build_steps = build.fetch('steps')
publish_steps = publish.fetch('steps')
registry = 'https://registry.npmjs.org'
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
    jobs.keys == %w[build publish] &&
    !build.key?('permissions') && !build.key?('environment') &&
    publish.fetch('needs') == 'build' &&
    publish.fetch('environment') == 'npm' &&
    publish.fetch('permissions') == { 'contents' => 'read', 'id-token' => 'write' })
uses = (build_steps + publish_steps).filter_map { |step| step['uses'] }
check.call('every action is pinned to a full SHA', !uses.empty? && uses.all? { |ref| ref.match?(/@[0-9a-f]{40}\z/) })
check.call('the publish job neither checks out nor builds the project',
  publish_steps.none? { |step| step['uses']&.start_with?('actions/checkout@') } &&
    publish_steps.none? { |step| step['run'].to_s.match?(/\b(?:bun|build-check\.sh|pack\.ts)\b/) })
check.call('public npm publishing uses no static credential',
  build_steps[0].fetch('with').fetch('persist-credentials') == false &&
    publish_steps[0].fetch('with').fetch('registry-url') == registry &&
    !workflow.to_s.match?(/\b(?:secrets\.|NPM_TOKEN\b|NODE_AUTH_TOKEN\b)/))

tag_step = build_steps.find { |step| step['name'] == 'Check release tag' }
pack_step = build_steps.find { |step| step['run'] == 'bash scripts/trailcam/build-check.sh bun scripts/trailcam/pack.ts' }
upload = build_steps.find { |step| step['uses']&.start_with?('actions/upload-artifact@') }
download = publish_steps.find { |step| step['uses']&.start_with?('actions/download-artifact@') }
publish_step = publish_steps.last
check.call('verify the release tag, then build and pack, then upload the tarball',
  tag_step && pack_step && upload &&
    build_steps.index(tag_step) < build_steps.index(pack_step) && build_steps.index(pack_step) < build_steps.index(upload))
check.call('the publish job downloads the artifact the build job uploaded',
  download && upload.dig('with', 'name') == download.dig('with', 'name') &&
    upload.dig('with', 'path') == 'dist/trailcam-*.tgz' &&
    download.dig('with', 'path') == '${{ runner.temp }}/trailcam-package' &&
    publish_steps.index(download) < publish_steps.index(publish_step))
check.call('only the verified build step receives the GitHub token',
  pack_step.dig('env', 'GITHUB_TOKEN') == '${{ github.token }}' &&
    [workflow, build, publish, *(build_steps - [pack_step]), *publish_steps]
      .none? { |entry| entry.fetch('env', {}).key?('GITHUB_TOKEN') })
check.call('tag validation and publication receive the GitHub prerelease flag',
  [tag_step, publish_step].all? { |step| step.dig('env', 'PRERELEASE') == '${{ toJSON(github.event.release.prerelease) }}' })

version = JSON.parse(File.read(File.join(root, 'trailcam.version.json'))).fetch('version')
tag_guard = lambda do |tag, prerelease|
  Open3.capture3({ 'GITHUB_REF_NAME' => tag, 'PRERELEASE' => prerelease, 'GITHUB_ENV' => '/dev/stdout' },
                 'bash', '-euc', tag_step.fetch('run'), chdir: root)
end

# Run the real publish step against a fake downloaded artifact, with npm replaced by an argv printer.
run_publish = lambda do |tag, prerelease, manifest: nil, extra: nil, link: false, name: nil|
  Dir.mktmpdir do |temp|
    packed = tag.delete_prefix('v')
    source = File.join(temp, 'src', 'package')
    FileUtils.mkdir_p(source)
    File.write(File.join(source, 'package.json'),
               JSON.generate(manifest || { 'name' => '@thesiclab/trailcam', 'version' => packed }))
    File.symlink('/etc/passwd', File.join(source, 'link')) if link
    artifacts = File.join(temp, 'trailcam-package')
    FileUtils.mkdir_p(artifacts)
    tarball = File.join(artifacts, name || "trailcam-#{packed}.tgz")
    _, status = Open3.capture2e('tar', '-czf', tarball, '-C', File.join(temp, 'src'), 'package')
    abort 'tar failed' unless status.success?
    File.write(File.join(artifacts, extra), '') if extra
    env = { 'RELEASE_TAG' => tag, 'PRERELEASE' => prerelease, 'RUNNER_TEMP' => temp }
    output, status = Open3.capture2e(env, 'bash', '-euc', "npm() { printf 'npm:%s\\n' \"$@\"; }\n#{publish_step.fetch('run')}")
    args = output.lines.filter_map { |line| line.chomp.delete_prefix('npm:') if line.start_with?('npm:') }
    [status.success?, args, File.join(artifacts, "trailcam-#{packed}.tgz")]
  end
end

nightly = "#{version}-nightly.20280229"
other = "#{version.split('.').first.to_i + 1}.0.0"
[[version, 'false', 'latest'], [nightly, 'true', 'nightly']].each do |packed, prerelease, channel|
  output, error, status = tag_guard.call("v#{packed}", prerelease)
  abort error unless status.success?
  env = output.lines.to_h { |line| line.chomp.split('=', 2) }
  check.call("#{channel} packs the tagged version", env.fetch('TRAILCAM_PACK_VERSION') == packed)
  ok, args, tarball = run_publish.call("v#{packed}", prerelease)
  check.call("#{channel} publishes only the matching tarball from the public registry with provenance", ok &&
    args == ['publish', tarball, '--ignore-scripts', '--provenance', "--registry=#{registry}",
             "--@thesiclab:registry=#{registry}", '--access', 'public', '--tag', channel])
end

[
  ['an unscoped manifest', { manifest: { 'name' => 'trailcam', 'version' => version } }],
  ['a mismatched version', { manifest: { 'name' => '@thesiclab/trailcam', 'version' => other } }],
  ['package-controlled publish settings',
   { manifest: { 'name' => '@thesiclab/trailcam', 'version' => version, 'publishConfig' => { 'registry' => 'https://evil.invalid' } } }],
  ['a second file in the artifact', { extra: 'trailcam-other.tgz' }],
  ['a symlink member', { link: true }],
  ['a tarball for another version', { name: "trailcam-#{other}.tgz" }]
].each do |label, options|
  ok, args, = run_publish.call("v#{version}", 'false', **options)
  check.call("publish refuses #{label} without calling npm", !ok && args.empty?)
end
[["v#{nightly}", 'false'], ["v#{version}", 'true'], ["v#{version}-rc.1", 'true']].each do |tag, prerelease|
  ok, args, = run_publish.call(tag, prerelease)
  check.call("publish refuses #{tag} with prerelease=#{prerelease} without calling npm", !ok && args.empty?)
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
