import { PrismaClient } from '@prisma/client';
import { minioClient } from '../services/minioClient.js';
import { GoogleGenerativeAI } from '@google/generative-ai';
import crypto from 'crypto';

const prisma = new PrismaClient();
const BUCKET_NAME = process.env.MINIO_BUCKET || 'imagens-medicas';
const MINIO_PUBLIC_URL = (
    process.env.MINIO_PUBLIC_URL ||
    `https://r9c8afcgfedu1s2dwalcfnmh.37.27.81.229.sslip.io/${BUCKET_NAME}`
).replace(/\/+$/, '');

export const criarConsulta = async (req, res) => {
    try {
        const { nome_paciente, medicoId } = req.body;
        const novaConsulta = await prisma.consulta.create({
            data: {
                nome_paciente,
                pacienteId: req.usuario.id,
                medicoId: medicoId || null
            }
        });
        res.status(201).json(novaConsulta);
    } catch (error) {
        console.error("Erro ao criar consulta:", error);
        res.status(500).json({ erro: "Erro ao criar consulta" });
    }
};

export const listarConsultas = async (req, res) => {
    try {
        const consultas = await prisma.consulta.findMany({
            where: { pacienteId: req.usuario.id },
            orderBy: { criadoEm: 'desc' }
        });
        res.json(consultas);
    } catch (error) {
        res.status(500).json({ erro: "Erro ao buscar histórico" });
    }
};

export const listarMensagens = async (req, res) => {
    try {
        const { id } = req.params;
        const mensagens = await prisma.mensagem.findMany({
            where: { consultaId: id },
            orderBy: { criadoEm: 'asc' }
        });
        res.json(mensagens);
    } catch (error) {
        res.status(500).json({ erro: "Erro ao buscar mensagens" });
    }
};

export const listarMedicos = async (req, res) => {
    try {
        const medicos = await prisma.medico.findMany({
            select: { id: true, nome: true, crm: true }
        });
        res.json(medicos);
    } catch (error) {
        res.status(500).json({ erro: "Erro ao buscar a lista de médicos." });
    }
};

export const enviarMensagem = async (req, res) => {
    try {
        const { consultaId, texto, ia_utilizada, prompt_utilizado } = req.body;
        const imagem = req.file;

        if (!consultaId) {
            return res.status(400).json({ erro: "consultaId é obrigatório." });
        }

        let imagemUrl = null;
        const conteudoParaIA = [];

        const temRelato = texto && texto.trim() !== "" && texto.trim() !== "Imagem enviada para triagem.";
        const textoDoPaciente = temRelato ? texto.trim() : "Imagem enviada para triagem.";

        let instrucaoEspecial = "Você é um assistente de pré-triagem dermatológica. Forneça uma análise clínica objetiva, educada e preliminar da lesão mostrada.";

        try {
            const promptDb = await prisma.prompt.findUnique({
                where: { chave: prompt_utilizado || 'padrao' }
            });

            if (promptDb && promptDb.ativo) {
                instrucaoEspecial = promptDb.instrucao;
            } else if ((prompt_utilizado || 'padrao') !== 'padrao') {
                const promptPadrao = await prisma.prompt.findUnique({
                    where: { chave: 'padrao' }
                });
                if (promptPadrao && promptPadrao.ativo) {
                    instrucaoEspecial = promptPadrao.instrucao;
                }
            }
        } catch (dbError) {
            console.error("Erro ao buscar prompt dinâmico, usando rede de segurança:", dbError);
        }

        let textoFinalParaIA = `[INSTRUÇÃO DE SISTEMA]: ${instrucaoEspecial}\n\n`;

        if (temRelato) {
            textoFinalParaIA += `[CONTEXTO CLÍNICO]: O paciente relatou a seguinte história sobre a lesão: "${textoDoPaciente}". Por favor, correlacione obrigatoriamente este relato com os achados visuais na imagem de forma empática e clínica.`;
        } else {
            textoFinalParaIA += `[CONTEXTO CLÍNICO]: O paciente não enviou nenhuma história clínica ou relato em texto, forneceu apenas a imagem. Faça a sua análise baseando-se estritamente na avaliação morfológica visual da imagem.`;
        }

        conteudoParaIA.push(textoFinalParaIA);

        let avisoMinio = null;

        if (imagem) {
            const partesNome = imagem.originalname ? imagem.originalname.split('.') : ['jpg'];
            const extensao = partesNome.length > 1 ? partesNome.pop() : 'jpg';
            const nomeArquivo = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${extensao}`;

            try {
                const bucketExiste = await minioClient.bucketExists(BUCKET_NAME);
                if (!bucketExiste) {
                    await minioClient.makeBucket(BUCKET_NAME);
                }

                await minioClient.putObject(
                    BUCKET_NAME,
                    nomeArquivo,
                    imagem.buffer,
                    imagem.size,
                    { 'Content-Type': imagem.mimetype || 'image/jpeg' }
                );

                imagemUrl = `${MINIO_PUBLIC_URL}/${nomeArquivo}`;
            } catch (minioError) {
                avisoMinio = minioError?.message || 'Erro desconhecido ao acessar o MinIO';
                console.error("Aviso: falha ao enviar imagem ao MinIO (continuando fluxo):", minioError);
                imagemUrl = null;
            }

            conteudoParaIA.push({
                inlineData: {
                    data: imagem.buffer.toString("base64"),
                    mimeType: imagem.mimetype || 'image/jpeg'
                }
            });
        }

        await prisma.mensagem.create({
            data: {
                consultaId,
                role: 'user',
                texto: textoDoPaciente,
                imagem_url: imagemUrl
            }
        });

        let textoIA = "";
        let tempoDeProcessamento = 0;
        const chaveMontada = `${process.env.PARTE1 || ''}${process.env.PARTE2 || ''}`.trim();
        const chaveGemini = (
            chaveMontada ||
            process.env.GEMINI_API_KEY_NOVA ||
            process.env.GEMINI_API_KEY
        ).trim();

        if (!chaveGemini) {
            textoIA = "Erro: Falha ao gerar o laudo com a IA. A imagem e o seu relato foram guardados em segurança para análise médico(a) humana, para maior confiabilidade.";
        } else {
            try {
                const geminiClient = new GoogleGenerativeAI(chaveGemini);
                const model = geminiClient.getGenerativeModel({
                    model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"
                });

                const tempoInicio = Date.now();
                const result = await model.generateContent(conteudoParaIA);
                textoIA = result.response.text();
                const tempoFim = Date.now();
                tempoDeProcessamento = tempoFim - tempoInicio;
            } catch (iaError) {
                console.error("Erro na API do Gemini:", iaError);
                textoIA = `Erro: Falha ao gerar o laudo com a IA (${iaError?.message || "erro desconhecido"}). A imagem e o seu relato foram guardados em segurança para análise médica humana.`;
            }
        }

        const iaMensagem = await prisma.mensagem.create({
            data: {
                consultaId,
                role: 'assistant',
                texto: textoIA,
                ia_utilizada: ia_utilizada || 'gemini',
                prompt_utilizado: prompt_utilizado || 'padrao',
                latenciaMs: tempoDeProcessamento > 0 ? tempoDeProcessamento : null
            }
        });

        res.status(200).json({ sucesso: true, iaMensagem, avisoMinio });
    } catch (error) {
        console.error("Erro no chat:", error);
        res.status(500).json({ erro: "Erro interno ao processar a mensagem." });
    }
};

export const listarPromptsAtivos = async (req, res) => {
    try {
        const prompts = await prisma.prompt.findMany({
            where: { ativo: true },
            select: { titulo: true, chave: true },
            orderBy: { criadoEm: 'asc' }
        });
        res.json(prompts);
    } catch (error) {
        console.error("Erro ao buscar prompts ativos:", error);
        res.status(500).json({ erro: "Erro ao buscar prompts." });
    }
};