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
    job.fetch('permissions') == { 'contents' => 'read', 'id-token' => 'write' })
check.call('checkout and setup-node are pinned to full SHAs', steps.filter_map { |step| step['uses'] } == [
  'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09',
  'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce'
])
check.call('public npm publishing uses provenance and no static credential',
  steps[0].fetch('with').fetch('persist-credentials') == false &&
    steps[1].fetch('with').fetch('registry-url') == 'https://registry.npmjs.org' &&
    steps.last.fetch('run') == 'npm publish --provenance --access public "./$TRAILCAM_TARBALL"' &&
    !workflow.to_s.match?(/\b(?:secrets\.|NPM_TOKEN\b|NODE_AUTH_TOKEN\b)/))

tag_step = steps.find { |step| step['name'] == 'Check release tag' }
pack_step = steps.find { |step| step['run'] == 'bash scripts/trailcam/build-check.sh bun scripts/trailcam/pack.ts' }
check.call('verify the release tag, then run the verified build and the shared packer, then publish',
  tag_step && pack_step && steps.index(tag_step) < steps.index(pack_step) && pack_step != steps.last)
check.call('only the verified build step receives the GitHub token',
  pack_step.dig('env', 'GITHUB_TOKEN') == '${{ github.token }}' &&
    [workflow, job, *(steps - [pack_step])].none? { |entry| entry.fetch('env', {}).key?('GITHUB_TOKEN') })
version = JSON.parse(File.read(File.join(root, 'trailcam.version.json'))).fetch('version')
tag_guard = lambda do |tag|
  Open3.capture2e({ 'GITHUB_REF_NAME' => tag, 'GITHUB_ENV' => '/dev/stdout' },
                  'bash', '-euc', tag_step.fetch('run'), chdir: root)
end
artifact, accepted = tag_guard.call("v#{version}")
error, rejected = tag_guard.call('unrelated-tag')
check.call('only the matching tag exports the release tarball path',
  accepted.success? && artifact == "TRAILCAM_TARBALL=dist/trailcam-#{version}.tgz\n" &&
    !rejected.success? && error.include?("Release tag must be v#{version}") && !error.include?('TRAILCAM_TARBALL='))
puts "#{count} offline release checks passed"
