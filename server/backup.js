// Exports one account's Maestro data into a folder: data.json with its rows and files/<id> with its audio.
// SHA256SUMS lets a restore check every file with `sha256sum -c`. deploy/backup.sh encrypts the folder.
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import pg from 'pg'
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3'

const env = process.env
const owner = env.MAESTRO_BACKUP_OWNER
const output = process.argv[2]
if (!owner || !output || !env.MAESTRO_DATABASE_URL || !env.MAESTRO_BUCKET) {
  throw new Error('Usage: MAESTRO_BACKUP_OWNER=<sign-in id> node server/backup.js <empty folder>')
}

const database = new pg.Client({ connectionString: env.MAESTRO_DATABASE_URL })
const storage = new S3Client({ region: env.AWS_REGION || 'us-east-1', endpoint: env.MAESTRO_S3_ENDPOINT || undefined,
  forcePathStyle: Boolean(env.MAESTRO_S3_ENDPOINT) })

await database.connect()
try {
  await database.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  const rows = async sql => (await database.query(sql, [owner])).rows
  const data = {
    owner,
    exportedAt: new Date().toISOString(),
    files: await rows('SELECT * FROM maestro_library_files WHERE owner = $1 ORDER BY created_at'),
    charts: await rows(`SELECT c.* FROM maestro_library_charts c JOIN maestro_library_files f ON f.id = c.file_id
      WHERE f.owner = $1 ORDER BY c.file_id, c.lane, c.revision`),
    study: await rows('SELECT * FROM maestro_library_study WHERE owner = $1 ORDER BY id'),
    notebooks: await rows('SELECT * FROM maestro_library_notebooks WHERE owner = $1 ORDER BY created_at'),
  }
  await database.query('COMMIT')

  await mkdir(join(output, 'files'))
  const sums = []
  for (const file of data.files.filter(file => file.ready)) {
    const { Body } = await storage.send(new GetObjectCommand({ Bucket: env.MAESTRO_BUCKET, Key: 'files/' + file.id }))
    const hash = createHash('sha256')
    Body.on('data', chunk => hash.update(chunk))
    await pipeline(Body, createWriteStream(join(output, 'files', file.id)))
    if (hash.digest('base64') !== file.sha256) throw new Error(`Checksum mismatch for file ${file.id}`)
    sums.push(`${Buffer.from(file.sha256, 'base64').toString('hex')}  files/${file.id}`)
  }
  await writeFile(join(output, 'data.json'), JSON.stringify(data, null, 2) + '\n')
  await writeFile(join(output, 'SHA256SUMS'), sums.join('\n') + '\n')
  console.log(`Exported ${data.files.length} files, ${data.charts.length} chart revisions, ${data.study.length} Study entries, ${data.notebooks.length} notebooks.`)
} finally {
  await database.end()
}
