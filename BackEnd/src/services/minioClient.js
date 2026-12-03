import * as Minio from 'minio';
import 'dotenv/config';
import { Client } from 'minio';

const minioPort = Number(process.env.MINIO_PORT || 9005);

export const minioClient = new Client({
    endPoint: process.env.MINIO_ENDPOINT || 'minio',
    port: minioPort,
    useSSL: false,
    accessKey: process.env.MINIO_ROOT_USER || 'minio_smartderm',
    secretKey: process.env.MINIO_ROOT_PASSWORD || 'SmartDermStorage2026'
});

const bucketName = 'imagens-medicas';

async function inicializarMinio() {
    try {
        const existe = await minioClient.bucketExists(bucketName);
        if (!existe) {
            await minioClient.makeBucket(bucketName, 'us-east-1');
            console.log(`📦 Bucket '${bucketName}' criado com sucesso no MinIO!`);

            const policy = {
                Version: '2012-10-17',
                Statement: [
                    {
                        Action: ['s3:GetObject'],
                        Effect: 'Allow',
                        Principal: '*',
                        Resource: [`arn:aws:s3:::${bucketName}/*`]
                    }
                ]
            };
            await minioClient.setBucketPolicy(bucketName, JSON.stringify(policy));
            console.log("🔓 Política pública de leitura aplicada ao bucket.");
        } else {
            console.log(`📦 Bucket '${bucketName}' já está pronto no MinIO.`);
        }
    } catch (error) {
        console.error("❌ Erro ao conectar/criar bucket no MinIO:", error.message);
    }
}

inicializarMinio();